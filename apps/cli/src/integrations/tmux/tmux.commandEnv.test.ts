import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SpawnOptions } from 'node:child_process';
import { createTmuxMockChildProcess, type TmuxSpawnCall } from './tmux.spawnMock.testkit';

const { spawnMock, getLastSpawnCall, setLastSpawnCall } = vi.hoisted(() => {
    let lastSpawnCall: TmuxSpawnCall | null = null;
    return {
        spawnMock: vi.fn(),
        getLastSpawnCall: () => lastSpawnCall,
        setLastSpawnCall: (call: TmuxSpawnCall) => {
            lastSpawnCall = call;
        },
    };
});

vi.mock('child_process', () => ({
    spawn: spawnMock,
}));

describe('TmuxUtilities tmux subprocess environment', () => {
    beforeEach(() => {
        spawnMock.mockReset();
        spawnMock.mockImplementation((command: string, args: readonly string[], options: SpawnOptions) => {
            setLastSpawnCall({
                command,
                args: [...args],
                options,
            });
            return createTmuxMockChildProcess();
        });
    });

    it('passes TMUX_TMPDIR to tmux subprocess env when provided', async () => {
        vi.resetModules();
        const { TmuxUtilities } = await import('@/integrations/tmux');

        const utils = new TmuxUtilities('happy', { TMUX_TMPDIR: '/custom/tmux' });
        await utils.executeTmuxCommand(['list-sessions']);

        const call = getLastSpawnCall();
        expect(call).not.toBeNull();
        expect((call!.options.env as NodeJS.ProcessEnv | undefined)?.TMUX_TMPDIR).toBe('/custom/tmux');
    });

    it('does not forward TMUX/TMUX_PANE when TMUX_TMPDIR is configured (avoid wrong-server tmux client)', async () => {
        const originalTmux = process.env.TMUX;
        const originalPane = process.env.TMUX_PANE;
        process.env.TMUX = '/tmp/tmux-1/default,123,0';
        process.env.TMUX_PANE = '%0';
        try {
            vi.resetModules();
            const { TmuxUtilities } = await import('@/integrations/tmux');

            const utils = new TmuxUtilities('happy', { TMUX_TMPDIR: '/custom/tmux' });
            await utils.executeTmuxCommand(['list-sessions']);

            const call = getLastSpawnCall();
            expect(call).not.toBeNull();
            const env = call!.options.env as NodeJS.ProcessEnv | undefined;
            expect(env?.TMUX_TMPDIR).toBe('/custom/tmux');
            expect(env?.TMUX).toBeUndefined();
            expect(env?.TMUX_PANE).toBeUndefined();
        } finally {
            if (originalTmux === undefined) delete process.env.TMUX;
            else process.env.TMUX = originalTmux;
            if (originalPane === undefined) delete process.env.TMUX_PANE;
            else process.env.TMUX_PANE = originalPane;
        }
    });

    it('does not prepend a default send-keys target when the command already includes one', async () => {
        vi.resetModules();
        const { TmuxUtilities } = await import('@/integrations/tmux');

        const utils = new TmuxUtilities('happy');
        await utils.executeTmuxCommand(['send-keys', '-t', 'happy:claude.1', '-l', '--', 'queued prompt']);

        const call = getLastSpawnCall();
        expect(call).not.toBeNull();
        expect(call!.args).toEqual(['-u', 'send-keys', '-t', 'happy:claude.1', '-l', '--', 'queued prompt']);
    });

    it("runs every tmux client from / without PWD and resolves only non-absolute PATH segments", async () => {
        const originalPwd = process.env.PWD;
        const originalPath = process.env.PATH;
        process.env.PWD = "/mnt/stalled-sshfs/workspace";
        process.env.PATH = "/usr/local/bin:/usr/bin:/bin";
        try {
            vi.resetModules();
            const { TmuxUtilities } = await import("@/integrations/tmux");

            const utils = new TmuxUtilities("happy", { PWD: "/mnt/stalled-sshfs/override" });
            await utils.executeTmuxCommand(["list-clients"]);

            const call = getLastSpawnCall();
            expect(call).not.toBeNull();
            expect(call!.options.cwd).toBe("/");
            const env = call!.options.env as NodeJS.ProcessEnv | undefined;
            expect(env?.PWD).toBeUndefined();
            expect(env?.PATH).toBe("/usr/local/bin:/usr/bin:/bin");

            const baseCwd = process.cwd();
            const relUtils = new TmuxUtilities("happy", { PATH: `./mock-bin::/usr/bin` });
            await relUtils.executeTmuxCommand(["list-clients"]);
            const relEnv = getLastSpawnCall()!.options.env as NodeJS.ProcessEnv | undefined;
            expect(relEnv?.PATH).toBe(`${baseCwd}/mock-bin:${baseCwd}:/usr/bin`);
        } finally {
            if (originalPwd === undefined) delete process.env.PWD;
            else process.env.PWD = originalPwd;
            if (originalPath === undefined) delete process.env.PATH;
            else process.env.PATH = originalPath;
        }
    });

    it("strips ambient TMUX and TMUX_PANE when a per-call socketPath is passed", async () => {
        const originalTmux = process.env.TMUX;
        const originalPane = process.env.TMUX_PANE;
        process.env.TMUX = "/tmp/tmux-1/default,123,0";
        process.env.TMUX_PANE = "%0";
        try {
            vi.resetModules();
            const { TmuxUtilities } = await import("@/integrations/tmux");

            const utils = new TmuxUtilities("happy");
            await utils.executeTmuxCommand(["list-sessions"], undefined, undefined, undefined, "/tmp/per-call.sock");

            const env = getLastSpawnCall()!.options.env as NodeJS.ProcessEnv | undefined;
            expect(env?.TMUX).toBeUndefined();
            expect(env?.TMUX_PANE).toBeUndefined();
        } finally {
            if (originalTmux === undefined) delete process.env.TMUX;
            else process.env.TMUX = originalTmux;
            if (originalPane === undefined) delete process.env.TMUX_PANE;
            else process.env.TMUX_PANE = originalPane;
        }
    });
});
