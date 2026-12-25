import { describe, expect, it } from 'vitest';
import { resolveTmuxPlacement, type TerminalSpawnOptions } from './terminalConfig';

const linuxRuntime = { platform: 'linux', execPath: '/usr/bin/piggercode', uid: 1000 } as const;

const placementOf = (terminal?: TerminalSpawnOptions) => resolveTmuxPlacement({
  happyHomeDir: '/home/user/.piggercode', tmuxSocketRuntime: linuxRuntime, terminal,
});

describe('resolveTmuxPlacement', () => {
  it.each<[string, TerminalSpawnOptions | undefined]>([
    ['no terminal request', undefined],
    ['a request for tmux that names no place', { mode: 'tmux' }],
    ['no host at all, which older clients could ask for', { mode: 'plain' }],
    ['another host, which older clients could ask for', { mode: 'herdr', herdr: { sessionName: 'work' } }],
  ])("opens the window on PiggerCode's own tmux server for %s", (_request, terminal) => {
    expect(placementOf(terminal)).toEqual({ sessionName: 'happy', isolated: true, tmpDir: '/home/user/.piggercode/tmux' });
  });

  it.each<[string, TerminalSpawnOptions['tmux'], ReturnType<typeof placementOf>]>([
    ['its own server', { sessionName: 'work', isolated: true, tmpDir: '/srv/tmux' }, { sessionName: 'work', isolated: true, tmpDir: '/srv/tmux' }],
    ["the user's server", { sessionName: 'work', isolated: false }, { sessionName: 'work', isolated: false, tmpDir: null }],
    ["the user's current session", { sessionName: '', isolated: false, tmpDir: '   ' }, { sessionName: '', isolated: false, tmpDir: null }],
  ])('keeps the tmux place a start names (%s)', (_place, tmux, expected) => {
    expect(placementOf({ mode: 'tmux', tmux })).toEqual(expected);
  });

  it('gives each installed version on macOS a socket folder of its own', () => {
    const resolve = (version: string, tmpDir?: string) => resolveTmuxPlacement({
      happyHomeDir: '/Users/user/.piggercode',
      terminal: { mode: 'tmux', tmux: { ...(tmpDir ? { tmpDir } : {}) } },
      tmuxSocketRuntime: { platform: 'darwin', execPath: `/versions/${version}/piggercode`, uid: 501 },
    });
    const original = resolve('0.3.60');
    const updated = resolve('0.3.62');

    expect(original).not.toEqual(updated);
    expect(resolve('0.3.62')).toEqual(updated);
    expect(updated.tmpDir).toMatch(/^\/tmp\/piggercode-tmux-501-[0-9a-f]{24}$/u);
    expect(resolve('0.3.62', '/tmp/selected').tmpDir).toBe('/tmp/selected');
  });
});
