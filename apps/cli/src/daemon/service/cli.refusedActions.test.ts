import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderSystemdServiceUnit } from '@piggercode/cli-common/service';

import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { writeDaemonState } from '@/persistence';
import { captureStderr, captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { resolveDaemonServiceCliRuntimeFromEnv, resolveDaemonServicePaths, runDaemonServiceCliCommand } from './cli';

vi.mock('@/daemon/doctor', async (importOriginal) => {
  const [{ withCurrentProcessAsDaemonLifecycleOwner }, actual] = await Promise.all([
    import('@/testkit/process/daemonLifecycleOwner'),
    importOriginal<typeof import('@/daemon/doctor')>(),
  ]);
  return withCurrentProcessAsDaemonLifecycleOwner(actual);
});

const exitCodeBefore = process.exitCode;

afterEach(() => {
  process.exitCode = exitCodeBefore;
});

describe('a service action that is refused', () => {
  const manualDaemon = 'A manually started daemon is currently running';
  const notInstalled = 'Background service is not installed';

  async function onAComputer(
    { installed }: Readonly<{ installed: boolean }>,
    run: (definitionPath: string) => Promise<void>,
  ): Promise<void> {
    await withConfiguredDaemonTestHome({
      prefix: 'service-refused-',
      env: { PIGGERCODE_DAEMON_SERVICE_PLATFORM: 'linux' },
    }, async ({ homeDir }) => {
      const { installedPath } = resolveDaemonServicePaths(resolveDaemonServiceCliRuntimeFromEnv({ targetMode: 'default-following' }));
      if (installed) {
        mkdirSync(dirname(installedPath), { recursive: true });
        writeFileSync(installedPath, renderSystemdServiceUnit({
          description: 'PiggerCode Daemon',
          execStart: ['/usr/bin/piggercode', 'daemon', 'start-sync'],
          env: {
            PIGGERCODE_HOME_DIR: homeDir,
            PIGGERCODE_DAEMON_STARTUP_SOURCE: 'background-service',
            PIGGERCODE_DAEMON_SERVICE_TARGET_MODE: 'default-following',
            PIGGERCODE_PUBLIC_RELEASE_CHANNEL: 'stable',
          },
          wantedBy: 'default.target',
        }));
      }
      writeDaemonState({
        pid: process.pid,
        httpPort: 43117,
        startedAt: Date.now(),
        startedWithCliVersion: '0.0.0-manual',
        startupSource: 'manual',
      });
      process.exitCode = undefined;
      await run(installedPath);
    });
  }

  it.each([
    { action: 'install', installed: false, says: manualDaemon },
    { action: 'start', installed: true, says: manualDaemon },
    { action: 'restart', installed: true, says: manualDaemon },
    { action: 'restart', installed: false, says: notInstalled },
  ])('ends $action with a failing exit code: $says (installed: $installed)', async ({ action, installed, says }) => {
    await onAComputer({ installed }, async (definitionPath) => {
      const output = captureStderr();
      try {
        await runDaemonServiceCliCommand({ argv: [action] });
      } finally {
        output.restore();
      }
      expect(output.text()).toContain(says);
      expect(process.exitCode).toBe(1);
      expect(existsSync(definitionPath)).toBe(installed);
    });
  });

  // The desktop app takes the message from the answer; a failing exit code would show it the raw JSON instead.
  it('says so in the answer alone with --json', async () => {
    await onAComputer({ installed: false }, async () => {
      const output = captureStdoutJsonOutput();
      try {
        await runDaemonServiceCliCommand({ argv: ['restart', '--json'] });
        expect(output.json()).toMatchObject({ ok: false, error: 'not_installed', message: expect.stringContaining(notInstalled) });
      } finally {
        output.restore();
      }
      expect(process.exitCode).toBeUndefined();
    });
  });
});
