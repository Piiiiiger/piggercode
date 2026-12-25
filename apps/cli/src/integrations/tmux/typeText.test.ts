import { describe, expect, it } from 'vitest';

import { pasteTextViaTmuxBuffer, type TmuxCommandExecutor } from './typeText';

const PASTE = { target: 'happy:claude.1', bufferName: 'happier-test-buffer', submitDelayMs: 0 } as const;

describe('pasteTextViaTmuxBuffer', () => {
  it('loads prompt text through stdin, pastes with raw bracketed mode, and submits separately', async () => {
    const calls: Array<{ args: readonly string[]; stdin?: string | undefined }> = [];
    const executor: TmuxCommandExecutor = async (args, options) => {
      calls.push({ args: [...args], ...(options?.stdin !== undefined ? { stdin: options.stdin } : {}) });
      return {
        returncode: 0,
        stdout: '',
        stderr: '',
        command: [],
      };
    };
    await expect(pasteTextViaTmuxBuffer({
      executor,
      ...PASTE,
      text: 'alpha\nbeta',
    })).resolves.toEqual({ success: true });

    expect(calls).toEqual([
      {
        args: ['load-buffer', '-b', 'happier-test-buffer', '-'],
        stdin: 'alpha\nbeta',
      },
      {
        args: ['paste-buffer', '-p', '-r', '-d', '-b', 'happier-test-buffer', '-t', 'happy:claude.1'],
      },
      {
        args: ['send-keys', '-t', 'happy:claude.1', 'C-m'],
      },
    ]);
  });

  it('normalizes CR and CRLF to LF before loading the tmux buffer', async () => {
    const calls: Array<{ args: readonly string[]; stdin?: string | undefined }> = [];
    const executor: TmuxCommandExecutor = async (args, options) => {
      calls.push({ args: [...args], ...(options?.stdin !== undefined ? { stdin: options.stdin } : {}) });
      return {
        returncode: 0,
        stdout: '',
        stderr: '',
        command: [],
      };
    };
    await pasteTextViaTmuxBuffer({
      executor,
      ...PASTE,
      text: 'alpha\r\nbeta\rgamma',
    });

    expect(calls[0]).toEqual({
      args: ['load-buffer', '-b', 'happier-test-buffer', '-'],
      stdin: 'alpha\nbeta\ngamma',
    });
  });

  it('reports load-buffer failure as pre-write with no duplicate risk', async () => {
    const calls: readonly string[][] = [];
    const executor: TmuxCommandExecutor = async (args) => {
      (calls as string[][]).push([...args]);
      return {
        returncode: 1,
        stdout: '',
        stderr: 'load failed',
        command: [],
      };
    };
    await expect(pasteTextViaTmuxBuffer({
      executor,
      ...PASTE,
      text: 'queued prompt',
    })).resolves.toEqual({
      success: false,
      reason: 'load_failed',
      duplicateRisk: 'none',
    });
    expect(calls).toEqual([
      ['load-buffer', '-b', 'happier-test-buffer', '-'],
    ]);
  });

  it('cleans up a loaded buffer when paste-buffer fails before submit', async () => {
    const calls: readonly string[][] = [];
    const executor: TmuxCommandExecutor = async (args) => {
      (calls as string[][]).push([...args]);
      return {
        returncode: args[0] === 'paste-buffer' ? 1 : 0,
        stdout: '',
        stderr: args[0] === 'paste-buffer' ? 'paste failed' : '',
        command: [],
      };
    };
    await expect(pasteTextViaTmuxBuffer({
      executor,
      ...PASTE,
      text: 'queued prompt',
    })).resolves.toEqual({
      success: false,
      reason: 'paste_failed',
      duplicateRisk: 'none',
    });
    expect(calls).toEqual([
      ['load-buffer', '-b', 'happier-test-buffer', '-'],
      ['paste-buffer', '-p', '-r', '-d', '-b', 'happier-test-buffer', '-t', 'happy:claude.1'],
      ['delete-buffer', '-b', 'happier-test-buffer'],
    ]);
  });

  it('treats paste-buffer timeout as ambiguous during-write delivery', async () => {
    const executor: TmuxCommandExecutor = async (args) => ({
      returncode: args[0] === 'paste-buffer' ? 1 : 0,
      stdout: '',
      stderr: '',
      command: [],
      ...(args[0] === 'paste-buffer' ? { timedOut: true } : {}),
    });
    await expect(pasteTextViaTmuxBuffer({
      executor,
      ...PASTE,
      text: 'queued prompt',
    })).resolves.toEqual({
      success: false,
      reason: 'timeout',
      duplicateRisk: 'possible',
    });
  });

  it('reports likely duplicate risk when submit times out after paste succeeds', async () => {
    const executor: TmuxCommandExecutor = async (args) => ({
      returncode: args[0] === 'send-keys' ? 1 : 0,
      stdout: '',
      stderr: '',
      command: [],
      ...(args[0] === 'send-keys' ? { timedOut: true } : {}),
    });
    await expect(pasteTextViaTmuxBuffer({
      executor,
      ...PASTE,
      text: 'queued prompt',
    })).resolves.toEqual({
      success: false,
      reason: 'timeout',
      duplicateRisk: 'likely',
    });
  });
});
