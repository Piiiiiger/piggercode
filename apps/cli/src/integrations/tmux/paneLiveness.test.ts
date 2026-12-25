import { describe, expect, it } from 'vitest';

import { evaluateTmuxPaneLiveness, type TmuxPaneLivenessExecutor } from './paneLiveness';

type Answer = Readonly<{ returncode?: number; stdout?: string; stderr?: string; timedOut?: boolean }> | null;

/** The tmux program is the boundary: one answer for "is there such a target", one for its pane. */
function tmux(target: Answer, pane: Answer = {}): TmuxPaneLivenessExecutor {
  return async (args) => {
    const answer = args[0] === 'has-session' ? target : pane;
    return answer && { returncode: 0, stdout: '', stderr: '', command: [...args], ...answer };
  };
}

const look = (executor: TmuxPaneLivenessExecutor) => evaluateTmuxPaneLiveness({ executor, target: '=owner:@7' });

describe('evaluateTmuxPaneLiveness', () => {
  it('asks for its own target, and takes the pane as tmux reports it', async () => {
    const asked: Array<readonly string[]> = [];
    const answers = tmux({}, { stdout: '0\n' });
    await expect(look(async (args) => {
      asked.push(args);
      return await answers(args);
    })).resolves.toBe('alive');
    expect(asked).toEqual([
      ['has-session', '-t', '=owner:@7'],
      ['display-message', '-p', '-t', '=owner:@7', '#{pane_dead}'],
    ]);

    await expect(look(tmux({}, { stdout: '1\n' }))).resolves.toBe('dead');
  });

  it.each([
    'error connecting to /private/tmp/tmux-501/default (No such file or directory)',
    'no server running on /private/tmp/tmux-501/default',
    "can't find session: missing",
    "can't find window: missing",
    "can't find pane: missing",
  ])('takes a target tmux says it does not have for dead: %s', async (stderr) => {
    // tmux answers display-message for a missing window with the pane that is current in its session.
    await expect(look(tmux({ returncode: 1, stderr }, { stdout: '0\n' }))).resolves.toBe('dead');
    await expect(look(tmux({}, { returncode: 1, stderr }))).resolves.toBe('dead');
  });

  it.each<readonly [string, Answer]>([
    ['another failure', { returncode: 1, stderr: 'permission denied' }],
    ['an absence without a target', { returncode: 1, stderr: "can't find pane" }],
    ['no answer in time', { returncode: 1, stderr: 'no server running on /tmp/tmux-501/default', timedOut: true }],
    ['no tmux', null],
  ])('says nothing after %s', async (_case, answer) => {
    await expect(look(tmux(answer, { stdout: '0\n' }))).resolves.toBe('inconclusive');
    await expect(look(tmux({}, answer))).resolves.toBe('inconclusive');
  });

  it('says nothing about an answer it cannot read', async () => {
    await expect(look(tmux({}, { stdout: '\n' }))).resolves.toBe('inconclusive');
  });
});
