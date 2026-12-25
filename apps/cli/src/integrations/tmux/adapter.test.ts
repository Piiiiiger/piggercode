import { describe, expect, it, vi } from 'vitest';

import {
  createTmuxTerminalHostAdapter,
  resolveTmuxCommandEnvironmentForHostHandle,
} from './adapter';
import { TmuxUtilities } from './TmuxUtilities';

const TMUX_HANDLE = {
  kind: 'tmux',
  sessionName: 'happy',
  paneId: 'claude.1',
  attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared' },
} as const;

describe('createTmuxTerminalHostAdapter', () => {
  it('routes a persisted tmux host through its exact socket root', () => {
    expect(resolveTmuxCommandEnvironmentForHostHandle({
      ...TMUX_HANDLE,
      socketDir: '/tmp/happier-tmux-root',
    })).toEqual({ TMUX_TMPDIR: '/tmp/happier-tmux-root' });
    expect(resolveTmuxCommandEnvironmentForHostHandle(TMUX_HANDLE)).toBeUndefined();
  });

  it('keeps the exact owning session with an immutable tmux window id', async () => {
    const tmux = new TmuxUtilities();
    const executeTmuxCommand = vi.spyOn(tmux, 'executeTmuxCommand').mockResolvedValue({
      returncode: 0,
      stdout: '0\n',
      stderr: '',
      command: [],
    });
    const adapter = createTmuxTerminalHostAdapter({ tmux });

    await expect(adapter.evaluateLiveness({
      ...TMUX_HANDLE,
      paneId: '@7',
    })).resolves.toBe('alive');

    expect(executeTmuxCommand).toHaveBeenCalledWith([
      'display-message',
      '-p',
      '-t',
      '=happy:@7',
      '#{pane_dead}',
    ]);
  });

  it('destroys only the owned tmux window for shared topology', async () => {
    const tmux = new TmuxUtilities();
    const killWindow = vi.spyOn(tmux, 'killWindow').mockResolvedValue(true);
    const executeTmuxCommand = vi.spyOn(tmux, 'executeTmuxCommand');
    const adapter = createTmuxTerminalHostAdapter({ tmux });

    await adapter.dispose(TMUX_HANDLE);

    expect(killWindow).toHaveBeenCalledWith('=happy:claude.1');
    expect(executeTmuxCommand).not.toHaveBeenCalledWith(['kill-session'], expect.anything());
  });

  it('destroys the owned tmux session for exclusive topology', async () => {
    const tmux = new TmuxUtilities();
    const killWindow = vi.spyOn(tmux, 'killWindow').mockResolvedValue(true);
    const executeTmuxCommand = vi.spyOn(tmux, 'executeTmuxCommand').mockResolvedValue({
      returncode: 0,
      stdout: '',
      stderr: '',
      command: ['kill-session'],
    });
    const adapter = createTmuxTerminalHostAdapter({ tmux });

    await adapter.dispose({
      ...TMUX_HANDLE,
      attachMetadata: { ...TMUX_HANDLE.attachMetadata, topology: 'exclusive' },
    });

    expect(executeTmuxCommand).toHaveBeenCalledWith(['kill-session'], '=happy');
    expect(killWindow).not.toHaveBeenCalled();
  });

  it('does not report shared tmux destruction when the owned window was not removed', async () => {
    const tmux = new TmuxUtilities();
    vi.spyOn(tmux, 'killWindow').mockResolvedValue(false);
    const adapter = createTmuxTerminalHostAdapter({ tmux });

    await expect(adapter.dispose(TMUX_HANDLE)).rejects.toThrow(/owned tmux window/i);
  });
});
