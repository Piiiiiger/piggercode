import { describe, expect, it, vi } from 'vitest';

import { runTmuxAttach } from '@/terminal/attachment/tmuxAttach';

type SpawnTmuxCall = {
  args: string[];
  env: NodeJS.ProcessEnv;
  stdio: 'inherit' | 'ignore';
};

describe('runTmuxAttach', () => {
  it('attaches through a temporary single-window tmux session when attaching from outside tmux', async () => {
    const spawnTmuxFn = vi.fn<(params: SpawnTmuxCall) => Promise<number>>(async (_params) => 0);

    await runTmuxAttach({
      sessionId: 'sid-1',
      terminal: {
        mode: 'tmux',
        requested: 'tmux',
        tmux: { target: 'happy:window-1' },
      },
    }, {
      isTmuxAvailableFn: async () => true,
      spawnTmuxFn,
      nowMs: 5678,
      processId: 1234,
      insideTmux: false,
    });

    expect(spawnTmuxFn.mock.calls.map(([call]) => call)).toEqual([
      {
        args: ['select-window', '-t', '=happy:window-1'],
        env: expect.any(Object),
        stdio: 'ignore',
      },
      {
        args: [
          'new-session',
          '-d',
          '-s',
          'happy-attach-sid-1-1234-5678',
          '-n',
          '__happier_attach_placeholder__',
          'sleep 2147483647',
        ],
        env: expect.any(Object),
        stdio: 'ignore',
      },
      {
        args: [
          'set-option', '-t', 'happy-attach-sid-1-1234-5678', 'status', 'off',
          ';', 'set-option', '-t', 'happy-attach-sid-1-1234-5678', 'mouse', 'on',
        ],
        env: expect.any(Object),
        stdio: 'ignore',
      },
      {
        args: ['link-window', '-s', '=happy:window-1', '-t', 'happy-attach-sid-1-1234-5678:'],
        env: expect.any(Object),
        stdio: 'ignore',
      },
      {
        args: ['kill-window', '-t', 'happy-attach-sid-1-1234-5678:__happier_attach_placeholder__'],
        env: expect.any(Object),
        stdio: 'ignore',
      },
      {
        args: [
          'set-option', '-q', '-w', '-t', '=happy:window-1', 'allow-passthrough', 'on',
          ';', 'set-option', '-q', '-w', '-t', '=happy:window-1', 'fill-character', ' ',
          ';', 'set-hook', '-w', '-t', '=happy:window-1', 'pane-mode-changed',
          "if-shell -F '#{&&:#{==:#{pane_mode},copy-mode},#{&&:#{==:#{history_size},0},#{?selection_present,0,1}}}' 'send-keys -X cancel'",
          ';', 'bind-key', '-T', 'copy-mode', 'WheelUpPane', 'send-keys', '-X', 'scroll-up',
          ';', 'bind-key', '-T', 'copy-mode', 'WheelDownPane', 'send-keys', '-X', 'scroll-down',
          ';', 'bind-key', '-T', 'copy-mode-vi', 'WheelUpPane', 'send-keys', '-X', 'scroll-up',
          ';', 'bind-key', '-T', 'copy-mode-vi', 'WheelDownPane', 'send-keys', '-X', 'scroll-down',
        ],
        env: expect.any(Object),
        stdio: 'ignore',
      },
      {
        args: [
          'attach-session', '-t', 'happy-attach-sid-1-1234-5678',
          ';', 'set-option', '-t', 'happy-attach-sid-1-1234-5678', 'destroy-unattached', 'on',
        ],
        env: expect.any(Object),
        stdio: 'inherit',
      },
      {
        args: ['kill-session', '-t', 'happy-attach-sid-1-1234-5678'],
        env: expect.any(Object),
        stdio: 'ignore',
      },
    ]);
  });

  it('passes -u to tmux so attached sessions keep UTF-8 when the daemon inherits no locale', async () => {
    const spawned: Array<{ command: string; args: readonly string[] }> = [];
    await runTmuxAttach({
      sessionId: 'sid-utf8',
      terminal: {
        mode: 'tmux',
        requested: 'tmux',
        tmux: { target: 'happy:window-1' },
      },
    }, {
      isTmuxAvailableFn: async () => true,
      insideTmux: true,
      spawnProcessFn: ((command: string, args?: readonly string[]) => {
        spawned.push({ command, args: Array.isArray(args) ? [...args] : [] });
        const listeners: Record<string, Array<(code: number) => void>> = {};
        queueMicrotask(() => {
          for (const listener of listeners.exit ?? []) listener(0);
        });
        return {
          once(event: string, listener: (code: number) => void) {
            (listeners[event] ??= []).push(listener);
            return this;
          },
        } as unknown as ReturnType<typeof import('node:child_process').spawn>;
      }) as typeof import('node:child_process').spawn,
    });

    expect(spawned).toEqual([
      { command: 'tmux', args: ['-u', 'select-window', '-t', '=happy:window-1'] },
    ]);
  });

  it("times out a hung non-interactive tmux setup command instead of blocking attach forever", async () => {
    const killed = vi.fn();
    const fakeChild = {
      once: vi.fn(),
      kill: killed,
    } as any;
    const spawnProcessFn = vi.fn(() => fakeChild) as any;

    const exitCode = await runTmuxAttach(
      {
        sessionId: "sid-hung",
        terminal: { mode: "tmux", requested: "tmux", tmux: { target: "happy:window-1" } },
      },
      {
        isTmuxAvailableFn: async () => true,
        spawnProcessFn,
        insideTmux: false,
        setupCommandTimeoutMs: 25,
      } as any,
    );

    expect(exitCode).toBe(1);
    expect(killed).toHaveBeenCalled();
  });


  it("runs both ignore setup commands and inherited attach-session from / without PWD", async () => {
    const originalPwd = process.env.PWD;
    process.env.PWD = "/mnt/stalled-sshfs/project";
    const recorded: Array<{ stdio: unknown; cwd: unknown; pwd: unknown }> = [];
    try {
      await runTmuxAttach(
        {
          sessionId: "sid-cwd",
          terminal: { mode: "tmux", requested: "tmux", tmux: { target: "happy:window-1" } },
        },
        {
          isTmuxAvailableFn: async () => true,
          insideTmux: false,
          spawnProcessFn: ((_cmd: string, _args?: readonly string[], opts?: import("node:child_process").SpawnOptions) => {
            recorded.push({
              stdio: opts?.stdio,
              cwd: opts?.cwd,
              pwd: (opts?.env as NodeJS.ProcessEnv | undefined)?.PWD,
            });
            const listeners: Record<string, Array<(code: number) => void>> = {};
            queueMicrotask(() => {
              for (const listener of listeners.exit ?? []) listener(0);
            });
            return {
              once(event: string, listener: (code: number) => void) {
                (listeners[event] ??= []).push(listener);
                return this;
              },
              kill: () => true,
            } as unknown as ReturnType<typeof import("node:child_process").spawn>;
          }) as typeof import("node:child_process").spawn,
        },
      );

      expect(recorded.some((r) => r.stdio === "ignore")).toBe(true);
      expect(recorded.some((r) => r.stdio === "inherit")).toBe(true);
      for (const call of recorded) {
        expect(call.cwd).toBe("/");
        expect(call.pwd).toBeUndefined();
      }
    } finally {
      if (originalPwd === undefined) delete process.env.PWD;
      else process.env.PWD = originalPwd;
    }
  });
});
