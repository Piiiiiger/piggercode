import { afterEach, describe, expect, it, vi } from 'vitest';

import { resolveSystemdUserSessionLaunchSpec } from './resolveSystemdUserSessionLaunchSpec';

describe('resolveSystemdUserSessionLaunchSpec', () => {
    afterEach(() => vi.restoreAllMocks());

    it('leaves launch to the caller when the jobs slice policy is unavailable', async () => {
        vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
        const execFile = vi.fn(async () => ({
            stdout: 'LoadState=loaded\nCPUWeight=50\nIOWeight=50\nMemoryHigh=infinity\n',
            stderr: '',
        }));

        await expect(resolveSystemdUserSessionLaunchSpec({
            launchSpec: { runtime: 'node', filePath: 'node', args: ['/runtime/index.mjs', 'codex'] },
            environment: { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/test/session-bus' },
            systemdUserResourceGovernorExecFile: execFile,
        })).resolves.toBeNull();
    });

    it('preserves the pinned runner invocation and environment in the provisioned jobs scope', async () => {
        vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
        const execFile = vi.fn(async () => ({
            stdout: 'LoadState=loaded\nCPUWeight=50\nIOWeight=50\nMemoryHigh=1073741824\n',
            stderr: '',
        }));
        const entrypoint = '/runtime/.runner-snapshots/immutable/index.mjs';

        const spec = await resolveSystemdUserSessionLaunchSpec({
            launchSpec: {
                runtime: 'node',
                filePath: 'node',
                args: ['--no-warnings', entrypoint, 'codex', '--happy-terminal-mode', 'tmux'],
                env: { PIGGERCODE_TEST_RUNNER_ENV: 'retained' },
            },
            environment: { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/test/session-bus' },
            systemdUserResourceGovernorExecFile: execFile,
        });

        expect(spec?.filePath).toBe('systemd-run');
        expect(spec?.args).toEqual(expect.arrayContaining([
            '--user', '--scope', '--slice=happier-jobs.slice',
            entrypoint, 'codex', '--happy-terminal-mode', 'tmux',
        ]));
        expect(spec?.env).toEqual({ PIGGERCODE_TEST_RUNNER_ENV: 'retained' });
    });
});
