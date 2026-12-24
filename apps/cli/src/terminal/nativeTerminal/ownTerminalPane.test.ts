import { describe, expect, it } from 'vitest';

import type { TmuxCommandResult } from '@/integrations/tmux/types';

import { createOwnTerminalPane } from './ownTerminalPane';

const ok = (stdout: string, command: readonly string[]): TmuxCommandResult => ({ returncode: 0, stdout, stderr: '', command: [...command] });

describe('createOwnTerminalPane', () => {
  it('is null outside tmux', () => {
    expect(createOwnTerminalPane({ env: {} })).toBeNull();
    expect(createOwnTerminalPane({ env: { TMUX: '/tmp/tmux-1/default,1,0' } })).toBeNull();
  });

  it('reads its own pane with the colours kept, enters a prompt, and presses Escape', async () => {
    const sent: string[][] = [];
    const buffers = new Map<string, string>();
    const pane = createOwnTerminalPane({
      env: { TMUX: '/tmp/tmux-1/default,1,0', TMUX_PANE: '%7' },
      executor: async (args, options) => {
        sent.push([...args]);
        if (args[0] === 'load-buffer') buffers.set(args[2]!, options?.stdin ?? '');
        return ok(args[0] === 'capture-pane' ? '\u001b[94m>\u001b[39m hi\n' : '', args);
      },
    });
    expect(pane).not.toBeNull();
    expect(await pane!.readScreen()).toContain('\u001b[94m>');
    expect(sent).toEqual([['capture-pane', '-p', '-e', '-t', '%7']]);
    sent.length = 0;
    const capture = await pane!.readCapture?.();
    expect(capture?.styledText).toContain('\u001b[94m>');
    expect(sent).toEqual([
      ['capture-pane', '-p', '-e', '-t', '%7'],
      ['display-message', '-p', '-t', '%7', '#{cursor_x}\t#{cursor_y}'],
    ]);

    sent.length = 0;
    // As a paste: after quick typing Codex takes the Enter for a line break in it, and does not send it.
    expect(await pane!.typeLine('Go on:\nthe tests')).toEqual({ success: true });
    const [[buffer, text]] = [...buffers] as [[string, string]];
    expect(text).toBe('Go on:\nthe tests');
    expect(sent).toEqual([
      ['load-buffer', '-b', buffer, '-'],
      ['paste-buffer', '-p', '-r', '-d', '-b', buffer, '-t', '%7'],
      ['send-keys', '-t', '%7', 'C-m'],
    ]);

    sent.length = 0;
    expect(await pane!.pressEscape()).toBe(true);
    expect(sent).toEqual([['send-keys', '-t', '%7', 'Escape']]);
  });

  it('empties its screen and its window title for the next CLI, and says when either did not work', async () => {
    const sent: string[][] = [];
    const paneWhere = (fails: string | null) => createOwnTerminalPane({
      env: { TMUX: '/tmp/tmux-1/default,1,0', TMUX_PANE: '%7' },
      executor: async (args) => {
        sent.push([...args]);
        return args[0] === fails ? { ...ok('', args), returncode: 1 } : ok('', args);
      },
    })!;
    expect(await paneWhere(null).clear()).toBe(true);
    expect(sent).toEqual([
      ['send-keys', '-R', '-t', '%7'],
      ['select-pane', '-t', '%7', '-T', ''],
    ]);
    expect(await paneWhere('send-keys').clear()).toBe(false);
    expect(await paneWhere('select-pane').clear()).toBe(false);
  });

  it('says it did not read, type or empty itself when tmux is gone', async () => {
    const pane = createOwnTerminalPane({
      env: { TMUX: '/tmp/tmux-1/default,1,0', TMUX_PANE: '%7' },
      executor: async () => null,
    });
    expect(await pane!.readScreen()).toBeNull();
    expect(await pane!.typeLine('x')).toMatchObject({ success: false, duplicateRisk: 'none' });
    expect(await pane!.pressEscape()).toBe(false);
    expect(await pane!.clear()).toBe(false);
  });
});
