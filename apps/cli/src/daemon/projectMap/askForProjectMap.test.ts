import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { markAgyHomeAdopted } from '@/backends/agy/accounts/agyHomeAdoption';
import { agyMachineAccounts } from '@/backends/agy/accounts/agyMachineAccounts';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { hasUserNamespaces, skipWithout } from '@/testkit/machineNeeds';

import { askForProjectMap } from './askForProjectMap';

/** In the place of agy: speaks ACP, looks at one file, and then answers with the home it runs in, or not at all. */
const AGY = `
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
if (process.argv[2] !== 'acp') { console.log('1.6.3'); process.exit(0); }
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
const update = (update) => send({ method: 'session/update', params: { sessionId: 's', update } });
const flag = (name) => process.argv.find((arg) => arg.startsWith('--' + name + '=')).slice(name.length + 3);
/** As agy does when it opens a session: that shows whose settings it read. */
const leaveTraces = () => {
  const shared = resolve(process.env.HOME, flag('gemini-dir'));
  const settings = resolve(shared, flag('app-data-dir'), flag('cli_dir_name'));
  for (const folder of [settings, join(shared, 'config')]) mkdirSync(join(folder, 'opened'), { recursive: true });
};
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') send({ id, result: { protocolVersion: 1, agentCapabilities: {} } });
  else if (method === 'session/new') {
    leaveTraces();
    send({ id, result: { sessionId: 's', modes: { currentModeId: 'agent', availableModes: [{ id: 'agent', name: 'Agent' }, { id: 'plan', name: 'Plan' }] } } });
  }
  else if (method === 'session/prompt') {
    writeFileSync(process.env.HOME + '/pid', String(process.pid));
    const [, project] = /The project of this task is in (.+?)\\. It is/.exec(params.prompt[0].text);
    update({ sessionUpdate: 'tool_call', toolCallId: 't', title: 'Read', kind: 'read', status: 'in_progress', rawInput: { AbsolutePath: project + '/src/shop.ts' } });
    if (JSON.stringify(params).includes('never answers')) continue;
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'home: ' + process.env.HOME } });
    send({ id, result: { stopReason: 'end_turn' } });
  } else if (id !== undefined) send({ id, result: {} });
}
`;

describe.skipIf(process.platform !== 'linux' || skipWithout({ 'user namespaces': hasUserNamespaces() }))('asking Antigravity', () => {
  const env = createEnvKeyScope(['HOME', 'PIGGERCODE_AGY_PATH']);
  let root: string;
  let folder: string;
  let login: string;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'pc-map-ask-'));
    folder = join(root, 'project');
    await mkdir(folder);
    await writeFile(join(root, 'agy.mjs'), AGY);
    await writeFile(join(root, 'agy'), `#!/bin/sh\nexec "${process.execPath}" "${join(root, 'agy.mjs')}" "$@"\n`);
    await chmod(join(root, 'agy'), 0o755);
    env.patch({ HOME: root, PIGGERCODE_AGY_PATH: join(root, 'agy') });

    // As the daemon leaves it: the logins PiggerCode keeps are all there are.
    const { accountsDir } = agyMachineAccounts();
    login = join(accountsDir, 'a');
    await mkdir(join(login, '.config', 'antigravity'), { recursive: true });
    await mkdir(join(login, '.gemini', 'antigravity-cli'), { recursive: true });
    await writeFile(join(login, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'), '{}');
    await markAgyHomeAdopted(accountsDir);
  });
  afterAll(async () => {
    env.restore();
    await rm(agyMachineAccounts().accountsDir, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  });

  const inUse = () => agyMachineAccounts().broker.activeAccountIds();
  const ask = (list: string, onLookingAt: (path: string) => void, signal = new AbortController().signal) => (
    askForProjectMap({ folder, agentId: 'agy', language: 'en', files: { list, complete: true }, signal, onLookingAt })
  );

  it('runs on a login of its own, says what it looks at, and lets go of the login', async () => {
    const meanwhile = { lookedAt: '', inUse: [] as readonly string[] };
    const answer = await ask('src/', (path) => { Object.assign(meanwhile, { lookedAt: path, inUse: inUse() }); });
    expect(answer).toBe(`home: ${login}`);
    expect(meanwhile).toEqual({ lookedAt: 'src/shop.ts', inUse: ['a'] });
    await vi.waitFor(() => expect(inUse()).toEqual([]));
  });

  it('ends it and lets go of the login when it is stopped', async () => {
    const stop = new AbortController();
    await expect(ask('never answers', () => { stop.abort(); }, stop.signal)).rejects.toMatchObject({ name: 'AbortError' });
    const pid = Number(await readFile(join(login, 'pid'), 'utf8'));
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow('ESRCH'), 10_000);
    expect(inUse()).toEqual([]);
  });
});
