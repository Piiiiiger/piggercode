import { describe, expect, it } from 'vitest';
import { resolveTerminalRequestFromSpawnOptions } from './terminalConfig';

const linuxRuntime = { platform: 'linux', execPath: '/usr/bin/piggercode', uid: 1000 } as const;

describe('resolveTerminalRequestFromSpawnOptions', () => {
  it('prefers typed terminal config over legacy TMUX_* env vars', () => {
    const resolved = resolveTerminalRequestFromSpawnOptions({
      happyHomeDir: '/home/user/.happy',
      tmuxSocketRuntime: linuxRuntime,
      terminal: {
        mode: 'tmux',
        tmux: {
          sessionName: 'happy',
          isolated: true,
        },
      },
      environmentVariables: {
        TMUX_SESSION_NAME: 'legacy-session',
        TMUX_TMPDIR: '/tmp/legacy',
      },
    });

    expect(resolved).toEqual({
      requested: 'tmux',
      tmux: {
        sessionName: 'happy',
        isolated: true,
        tmpDir: '/home/user/.happy/tmux',
        source: 'typed',
      },
    });
  });

  it('derives TMUX_TMPDIR from happyHomeDir when isolated and tmpDir not provided', () => {
    const resolved = resolveTerminalRequestFromSpawnOptions({
      happyHomeDir: '/x/.happy',
      tmuxSocketRuntime: linuxRuntime,
      terminal: { mode: 'tmux', tmux: { sessionName: 'happy', isolated: true } },
      environmentVariables: {},
    });

    expect(resolved).toEqual({
      requested: 'tmux',
      tmux: {
        sessionName: 'happy',
        isolated: true,
        tmpDir: '/x/.happy/tmux',
        source: 'typed',
      },
    });
  });

  it('selects separate macOS socket roots under /tmp/piggercode-tmux-<uid>-* after an executable path changes', () => {
    const resolve = (version: string, tmpDir?: string) => resolveTerminalRequestFromSpawnOptions({
      happyHomeDir: '/Users/user/.piggercode',
      terminal: { mode: 'tmux', tmux: { ...(tmpDir ? { tmpDir } : {}) } },
      tmuxSocketRuntime: { platform: 'darwin', execPath: `/versions/${version}/piggercode`, uid: 501 },
    });
    const original = resolve('0.3.60');
    const updated = resolve('0.3.62');

    expect(original).not.toEqual(updated);
    expect(resolve('0.3.62')).toEqual(updated);
    expect(updated).toMatchObject({
      requested: 'tmux',
      tmux: { tmpDir: expect.stringMatching(/^\/tmp\/piggercode-tmux-501-[0-9a-f]{24}$/u) },
    });
    expect(resolve('0.3.62', '/tmp/selected')).toMatchObject({ tmux: { tmpDir: '/tmp/selected' } });
  });

  it('falls back to legacy TMUX_* env vars when typed terminal config is absent', () => {
    const resolved = resolveTerminalRequestFromSpawnOptions({
      happyHomeDir: '/home/user/.happy',
      environmentVariables: {
        TMUX_SESSION_NAME: '',
        TMUX_TMPDIR: '/tmp/custom',
      },
    });

    expect(resolved).toEqual({
      requested: 'tmux',
      tmux: {
        sessionName: '',
        isolated: false,
        tmpDir: '/tmp/custom',
        source: 'legacy',
      },
    });
  });

  it('returns requested=plain when terminal mode is plain', () => {
    const resolved = resolveTerminalRequestFromSpawnOptions({
      happyHomeDir: '/home/user/.happy',
      terminal: { mode: 'plain' },
      environmentVariables: { TMUX_SESSION_NAME: 'should-be-ignored' },
    });

    expect(resolved).toEqual({ requested: 'plain' });
  });

  it('preserves explicit Herdr and Zellij requests instead of silently spawning plain', () => {
    expect(resolveTerminalRequestFromSpawnOptions({
      happyHomeDir: '/home/user/.happy',
      terminal: { mode: 'herdr', herdr: { sessionName: 'work' } },
    })).toEqual({ requested: 'herdr', herdr: { sessionName: 'work' } });

    expect(resolveTerminalRequestFromSpawnOptions({
      happyHomeDir: '/home/user/.happy',
      terminal: { mode: 'zellij' },
    })).toEqual({ requested: 'zellij' });
  });

  it('preserves explicit empty typed sessionName and null tmpDir when isolated=false', () => {
    const resolved = resolveTerminalRequestFromSpawnOptions({
      happyHomeDir: '/home/user/.happy',
      terminal: {
        mode: 'tmux',
        tmux: {
          sessionName: '',
          isolated: false,
          tmpDir: '   ',
        },
      },
      environmentVariables: {},
    });

    expect(resolved).toEqual({
      requested: 'tmux',
      tmux: {
        sessionName: '',
        isolated: false,
        tmpDir: null,
        source: 'typed',
      },
    });
  });

  it('ignores legacy TMUX_TMPDIR when TMUX_SESSION_NAME is absent', () => {
    const resolved = resolveTerminalRequestFromSpawnOptions({
      happyHomeDir: '/home/user/.happy',
      environmentVariables: {
        TMUX_TMPDIR: '/tmp/legacy',
      },
    });

    expect(resolved).toEqual({ requested: null });
  });
});
