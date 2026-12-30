import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createExecutionRunPermissionHandler } from '@/agent/executionRuns/policy/executionRunPermissionDecision';

import { ClaudeSdkAgentBackend } from './ClaudeSdkAgentBackend';

/** Writes, for each prompt it reads, what the play has for it. It repeats prompts only when it is told to, as Claude Code does. */
const PROGRAM = `
const fs = require('node:fs');
const { setTimeout: pause } = require('node:timers/promises');
const play = JSON.parse(fs.readFileSync(process.env.FAKE_CLAUDE_PLAY, 'utf8'));
const repeats = process.argv.includes('--replay-user-messages');
const uuids = new Map();
let work = Promise.resolve();
const write = (message) => process.stdout.write(JSON.stringify({ session_id: 'session-1', ...message }) + '\\n');
write({ type: 'system', subtype: 'init' });
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  if (message.type === 'control_request') {
    write({ type: 'control_response', response: { request_id: message.request_id, subtype: 'success' } });
    return;
  }
  const prompt = message.message.content;
  uuids.set('$' + prompt, message.uuid);
  work = work.then(async () => {
    for (const step of play[prompt]) {
      if (typeof step === 'number') await pause(step);
      else if (!step.isReplay) write(step);
      else if (repeats) write({ ...step, uuid: uuids.get(step.uuid) });
    }
  });
}).on('close', () => process.exit(0));
`;

/** The messages and counts are those of the real program, versions 1.0.128 to 2.1.358. A number is a pause in milliseconds. */
type Play = Readonly<Record<string, ReadonlyArray<object | number>>>;

/** Long enough for a turn that ends too early to be seen ending. */
const PAUSE = 60;
const init = { type: 'system', subtype: 'init' };
const repeats = (prompt: string) => ({ type: 'user', isReplay: true, uuid: `$${prompt}`, message: { role: 'user', content: prompt } });
const says = (text: string) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
const ends = (numTurns = 1) => ({ type: 'result', subtype: 'success', num_turns: numTurns, is_error: false });
const isStopped = { type: 'result', subtype: 'error_during_execution', num_turns: 2, is_error: true };
/** A command left in the background has ended, and Claude says so without being asked. */
const beginsByItself = [init, says('The build is done.'), { ...ends(), origin: { kind: 'task-notification' } }, PAUSE];

describe('ClaudeSdkAgentBackend: whose answer it is', () => {
  const claudePath = process.env.PIGGERCODE_CLAUDE_PATH;
  let dir: string | null = null;
  let backend: ClaudeSdkAgentBackend | null = null;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'piggercode-claude-turns-'));
    process.env.PIGGERCODE_CLAUDE_PATH = join(dir, 'claude.cjs');
    await writeFile(process.env.PIGGERCODE_CLAUDE_PATH, PROGRAM);
  });

  afterEach(async () => {
    await backend?.dispose();
    backend = null;
    if (claudePath === undefined) delete process.env.PIGGERCODE_CLAUDE_PATH;
    else process.env.PIGGERCODE_CLAUDE_PATH = claudePath;
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = null;
  });

  async function talk(play: Play) {
    if (!dir) throw new Error('The folder of the test is missing');
    await writeFile(join(dir, 'play.json'), JSON.stringify(play));
    const claude = new ClaudeSdkAgentBackend({
      cwd: dir,
      modelId: 'default',
      permissionHandler: createExecutionRunPermissionHandler({ permissionMode: 'no_tools' }),
      env: { ...process.env, CLAUDE_CONFIG_DIR: dir, FAKE_CLAUDE_PLAY: join(dir, 'play.json') },
    });
    backend = claude;
    const said: string[] = [];
    claude.onMessage((message) => {
      if (message.type === 'model-output' && message.fullText) said.push(message.fullText);
    });
    const { sessionId } = await claude.startSession();
    const ending = async () => {
      const outcome = await claude.waitForResponseComplete(2_000).then(() => 'done', (error: Error) => error.message);
      return { outcome, said: said.splice(0) };
    };
    return {
      said,
      leave: () => claude.dispose(),
      send: (prompt: string) => claude.sendPrompt(sessionId, prompt),
      add: (message: string) => claude.sendSteerPrompt(sessionId, message),
      cancel: () => claude.cancel(sessionId),
      ending,
      ask: async (prompt: string) => {
        await claude.sendPrompt(sessionId, prompt);
        return ending();
      },
    };
  }

  it('ends every prompt with its own result', async () => {
    const claude = await talk({
      first: [repeats('first'), says('one'), ends(3)],
      second: [init, repeats('second'), says('two'), ends()],
    });

    expect(await claude.ask('first')).toEqual({ outcome: 'done', said: ['one'] });
    expect(await claude.ask('second')).toEqual({ outcome: 'done', said: ['two'] });
  });

  it('fails the prompt whose own result is an error, and only that one', async () => {
    const claude = await talk({
      first: [repeats('first'), isStopped],
      second: [init, repeats('second'), says('two'), ends()],
    });

    expect(await claude.ask('first')).toEqual({ outcome: 'Claude SDK error: error_during_execution', said: [] });
    expect(await claude.ask('second')).toEqual({ outcome: 'done', said: ['two'] });
  });

  it.each([
    { form: 'one that Claude had taken up', first: [repeats('first')], late: [says('rest'), isStopped] },
    { form: 'one that Claude never repeats', first: [], late: [ends(0)] },
  ])('gives a prompt neither the late result nor the text of a cancelled one: $form', async ({ first, late }) => {
    for (const { answer, said } of [{ answer: [says('two')], said: ['two'] }, { answer: [], said: [] }]) {
      const claude = await talk({ first, second: [...late, PAUSE, init, repeats('second'), ...answer, ends()] });

      await claude.send('first');
      await claude.cancel();

      expect(await claude.ask('second')).toEqual({ outcome: 'done', said });
      await claude.leave();
    }
  });

  it.each([
    { form: 'a prompt that a hook refuses', steps: [init, ends(0)], said: [] },
    { form: 'a command of Claude Code, before 2.1.300', steps: [init, says('Total cost'), ends(0)], said: ['Total cost'] },
    {
      form: '/clear and, before 2.1.300, /compact',
      steps: [{ ...init, session_id: 'session-2' }, { type: 'system', subtype: 'compact_boundary' }, ends(0)],
      said: [],
    },
    {
      form: 'a command of the user, before 2.1.123',
      steps: [{ type: 'user', uuid: 'another', message: { role: 'user', content: 'What it stands for' } }, says('A'), says('B'), ends(4)],
      said: ['A\nB'],
    },
  ])('ends a prompt that Claude does not repeat: $form', async ({ steps, said }) => {
    const claude = await talk({ first: steps, second: [init, repeats('second'), says('two'), ends()] });

    expect(await claude.ask('first')).toEqual({ outcome: 'done', said });
    expect(await claude.ask('second')).toEqual({ outcome: 'done', said: ['two'] });
  });

  it.each([
    { form: 'a question', steps: [init, repeats('waiting'), says('one'), says('two'), ends()], said: ['one', 'one\ntwo'] },
    { form: 'a command without output', steps: [{ ...init, session_id: 'session-2' }, repeats('waiting'), ends(0)], said: [] },
    { form: 'a command that is repeated after its output', steps: [says('Total cost'), repeats('waiting'), ends(0)], said: ['Total cost'] },
    { form: 'a command that is not repeated', steps: [says('Total cost'), ends(0)], said: ['Total cost'] },
  ])('leaves out what Claude says in a turn it began by itself: $form', async ({ steps, said }) => {
    const claude = await talk({ waiting: [...beginsByItself, ...steps] });

    expect(await claude.ask('waiting')).toEqual({ outcome: 'done', said });
  });

  describe('a message added to a running turn', () => {
    it('shares the turn\'s result', async () => {
      const claude = await talk({ first: [repeats('first'), says('one')], added: [repeats('added'), says('and this'), ends(2)] });

      await claude.send('first');
      await claude.add('added');

      expect(await claude.ending()).toEqual({ outcome: 'done', said: ['one', 'one\nand this'] });
    });

    it('has an answer of its own when it came too late for the turn', async () => {
      const claude = await talk({
        first: [repeats('first')],
        added: [says('one'), ends(), PAUSE, init, repeats('added'), says('and this'), ends()],
        second: [init, repeats('second'), says('two'), ends()],
      });

      await claude.send('first');
      await claude.add('added');

      expect(await claude.ending()).toEqual({ outcome: 'done', said: ['one'] });
      await expect.poll(() => claude.said).toEqual(['and this']);
      expect(await claude.ask('second')).toEqual({ outcome: 'done', said: ['and this', 'two'] });
    });

    it('is answered first when the next prompt already waits by then', async () => {
      const claude = await talk({
        first: [repeats('first')],
        added: [says('one'), ends()],
        second: [init, repeats('added'), says('and this'), ends(), ...beginsByItself, init, repeats('second'), says('two'), ends()],
      });

      await claude.send('first');
      await claude.add('added');

      expect(await claude.ending()).toEqual({ outcome: 'done', said: ['one'] });
      expect(await claude.ask('second')).toEqual({ outcome: 'done', said: ['and this', 'and this\ntwo'] });
    });

    it('takes no result from a later prompt when a hook has dropped it', async () => {
      const claude = await talk({ first: [repeats('first')], dropped: [says('one'), ends()], refused: [init, ends(0)] });

      await claude.send('first');
      await claude.add('dropped');

      expect(await claude.ending()).toEqual({ outcome: 'done', said: ['one'] });
      expect(await claude.ask('refused')).toEqual({ outcome: 'done', said: [] });
    });
  });
});
