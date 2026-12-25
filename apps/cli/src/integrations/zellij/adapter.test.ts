import { afterEach, describe, expect, it, vi } from 'vitest';

const recordTerminalHostKillAudit = vi.hoisted(() => vi.fn());

vi.mock('@/daemon/sessionKillAudit', () => ({ recordTerminalHostKillAudit }));
vi.mock('@/ui/logger', () => ({ logger: { infoFile: vi.fn() } }));

import type { TerminalHostHandle } from '../terminalHost/_types';
import { ZellijActionTimeoutError, type ZellijActions, type ZellijPane } from './actions';
import { createZellijTerminalHostAdapter } from './adapter';

const done = { exitCode: 0, stdout: '', stderr: '' };
const NODE_PANE = { id: 1, is_plugin: false, is_focused: true, terminal_command: '/managed/node' };
const DEAD_PANE = { ...NODE_PANE, exited: true, exit_status: 127 };

/** The zellij program is the boundary: every command answers here, and says what it was asked. */
function zellij(answers: Partial<ZellijActions> & Readonly<{ panes?: readonly ZellijPane[] }> = {}) {
  const { panes, ...overrides } = answers;
  return {
    listPanes: vi.fn<ZellijActions['listPanes']>(async () => [...(panes ?? [NODE_PANE])]),
    closePane: vi.fn<ZellijActions['closePane']>(async () => undefined),
    killSession: vi.fn<ZellijActions['killSession']>(async () => done),
    deleteSession: vi.fn<ZellijActions['deleteSession']>(async () => done),
    ...overrides,
  };
}

function adapterOf(
  actions: ZellijActions,
  options: Partial<Parameters<typeof createZellijTerminalHostAdapter>[0]> = {},
) {
  return createZellijTerminalHostAdapter({
    zellijBinary: '/tools/zellij',
    happyHomeDir: '/current-home',
    inspectSocketPresence: async () => 'present',
    ...options,
    actions,
  });
}

function hostOf(overrides: Partial<TerminalHostHandle> = {}): TerminalHostHandle {
  return {
    kind: 'zellij',
    sessionName: 'session-a',
    paneId: 'terminal_1',
    attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared' },
    ...overrides,
  };
}

const EXCLUSIVE = { attachMetadata: { attachStrategy: 'terminal_host', topology: 'exclusive' } } as const;

describe('createZellijTerminalHostAdapter', () => {
  afterEach(() => {
    recordTerminalHostKillAudit.mockReset();
  });

  it('reports conclusive pane death without a client probe when the session socket is absent', async () => {
    // A client of a gone zellij server never answers.
    const actions = zellij({ listPanes: vi.fn(async () => { throw new ZellijActionTimeoutError('list-panes'); }) });

    await expect(adapterOf(actions, { inspectSocketPresence: async () => 'absent' })
      .evaluateLiveness(hostOf({ socketDir: '/attached-root' }))).resolves.toBe('dead');

    expect(actions.listPanes).not.toHaveBeenCalled();
  });

  it('looks at the zellij socket root the host was started with after the current root moved', async () => {
    const inspected: string[] = [];
    const actions = zellij();

    await expect(adapterOf(actions, {
      inspectSocketPresence: async ({ socketDir }) => {
        inspected.push(socketDir);
        return socketDir === '/attached-root' ? 'present' : 'absent';
      },
    }).evaluateLiveness(hostOf({ socketDir: '/attached-root' }))).resolves.toBe('alive');

    expect(inspected).toEqual(['/attached-root']);
    expect(vi.mocked(actions.listPanes).mock.calls.map(([params]) => params.env)).toEqual([
      { ZELLIJ_SOCKET_DIR: '/attached-root', ZELLIJ_SESSION_NAME: 'session-a' },
    ]);
  });

  it.each([
    ['of a marker that names no socket root', {}, 'absent', new Error('zellij client cannot establish a session')],
    ['whose program cannot be started', { socketDir: '/attached-root' }, 'present', Object.assign(new Error('spawn zellij ENOENT'), { code: 'ENOENT' })],
    ['that does not answer in time', { socketDir: '/attached-root' }, 'present', new ZellijActionTimeoutError('list-panes')],
  ] as const)('says nothing about a host %s', async (_case, host, presence, failure) => {
    const actions = zellij({ listPanes: vi.fn(async () => { throw failure; }) });

    await expect(adapterOf(actions, { inspectSocketPresence: async () => presence }).evaluateLiveness(hostOf(host)))
      .resolves.toBe('inconclusive');
    expect(actions.listPanes).toHaveBeenCalledTimes(1);
  });

  it('classifies an inactive zellij session as a dead host state', async () => {
    const actions = zellij({ listPanes: vi.fn(async () => { throw new Error('zellij list-panes failed: There is no active session!'); }) });

    await expect(adapterOf(actions).evaluateLiveness(hostOf())).resolves.toBe('dead');
  });

  it.each<readonly [string, readonly ZellijPane[], TerminalHostHandle]>([
    ['its command exited', [DEAD_PANE], hostOf()],
    ['zellij holds it before it reports an exit', [{ ...NODE_PANE, exited: false, is_held: true }], hostOf()],
    ['only a plugin pane has its number', [{ id: 0, is_plugin: true, exited: false, exit_status: null }, NODE_PANE], hostOf({ paneId: 'terminal_0' })],
    ['the host never had one', [NODE_PANE], hostOf({ paneId: undefined })],
  ])('takes a pane for dead when %s', async (_case, panes, host) => {
    await expect(adapterOf(zellij({ panes })).evaluateLiveness(host)).resolves.toBe('dead');
  });

  it('finds the one live pane of its command when zellij gave it another number', async () => {
    const actions = zellij({
      panes: [
        { id: 0, is_plugin: true, terminal_command: null },
        { id: 0, is_plugin: false, terminal_command: '/managed/node claude_local_launcher.cjs' },
        { id: 2, is_plugin: false, terminal_command: null },
      ],
    });

    await expect(adapterOf(actions).evaluateLiveness(hostOf({ expectedCommandFragments: ['node', 'claude_local_launcher.cjs'] })))
      .resolves.toBe('alive');
  });

  it.each<readonly [string, readonly string[], readonly string[]]>([
    ['another program', ['/managed/node', 'terminal_launch_spec_runner.cjs'], ['/bin/zsh']],
    [
      'the same runner for another launch',
      ['/managed/node', 'terminal_launch_spec_runner.cjs', '/tmp/spec-a/launch.json'],
      ['/managed/node terminal_launch_spec_runner.cjs /tmp/spec-b/launch.json'],
    ],
    ['the same executable only', ['node', 'claude_local_launcher.cjs'], ['/managed/node']],
    [
      'the same command twice',
      ['node', 'claude_local_launcher.cjs'],
      ['/managed/node claude_local_launcher.cjs', '/other/node claude_local_launcher.cjs'],
    ],
  ])('does not take %s for a pane that is gone', async (_case, expectedCommandFragments, commands) => {
    const panes = commands.map((terminal_command, index) => ({ id: index * 2, is_plugin: false, terminal_command }));

    await expect(adapterOf(zellij({ panes })).evaluateLiveness(hostOf({ expectedCommandFragments })))
      .resolves.toBe('dead');
  });

  it('gives every zellij command the configured time', async () => {
    const actions = zellij({ panes: [DEAD_PANE] });
    const adapter = adapterOf(actions, { actionTimeoutMs: 321 });

    await adapter.evaluateLiveness(hostOf());
    await adapter.dispose(hostOf());
    await adapter.dispose(hostOf(EXCLUSIVE));

    for (const action of Object.values(actions)) {
      expect(vi.mocked(action).mock.calls.map(([params]) => params.timeoutMs)).toEqual([321]);
    }
  });

  it('closes only its own pane of a shared zellij session', async () => {
    const actions = zellij();

    await adapterOf(actions).dispose(hostOf({ paneId: 'terminal_9' }));

    expect(vi.mocked(actions.closePane).mock.calls.map(([params]) => params.paneId)).toEqual(['terminal_9']);
    expect(actions.killSession).not.toHaveBeenCalled();
    expect(actions.deleteSession).not.toHaveBeenCalled();
    expect(recordTerminalHostKillAudit.mock.calls).toEqual([[expect.objectContaining({ zellijName: 'session-a', signal: 'close-pane' })]]);
  });

  it('closes nothing of a shared zellij session when it does not know its pane', async () => {
    const actions = zellij();

    await expect(adapterOf(actions).dispose(hostOf({ paneId: undefined }))).rejects.toThrow(/pane/i);

    expect(actions.closePane).not.toHaveBeenCalled();
    expect(actions.killSession).not.toHaveBeenCalled();
    expect(actions.deleteSession).not.toHaveBeenCalled();
  });

  it.each<readonly [string, () => ReturnType<ZellijActions['killSession']>]>([
    ['time out', async () => { throw new ZellijActionTimeoutError('kill-session'); }],
    ['fail', async () => ({ exitCode: 1, stdout: '', stderr: 'session still alive' })],
  ])('does not call its own zellij session closed when the commands for it %s', async (_case, answer) => {
    const actions = zellij({ killSession: vi.fn(answer), deleteSession: vi.fn(answer) });

    await expect(adapterOf(actions).dispose(hostOf(EXCLUSIVE))).rejects.toThrow(/owned zellij session/i);

    expect(actions.killSession).toHaveBeenCalledTimes(1);
    expect(actions.deleteSession).toHaveBeenCalledTimes(1);
  });

  it('treats an already-missing zellij session as disposed', async () => {
    const missing = async () => ({ exitCode: 1, stdout: '', stderr: 'No session named "session-a" found.\n' });

    await expect(adapterOf(zellij({ killSession: missing, deleteSession: missing })).dispose(hostOf(EXCLUSIVE))).resolves.toBeUndefined();

    expect(recordTerminalHostKillAudit.mock.calls.map(([record]) => record)).toEqual(['kill-session', 'delete-session'].map((signal) => ({
      actor: 'zellij.adapter',
      reason: 'dispose',
      sessionId: null,
      runnerPid: process.pid,
      zellijName: 'session-a',
      signal,
      callSite: 'integrations.zellij.adapter.dispose',
    })));
  });
});
