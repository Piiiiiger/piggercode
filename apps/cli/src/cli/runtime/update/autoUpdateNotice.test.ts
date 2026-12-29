import { describe, expect, it, vi } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { withTempDirSync } from '@/testkit/fs/tempDir';
import { captureConsoleText } from '@/testkit/logger/captureOutput';

import { maybeAutoUpdateNotice, maybeRefreshCliUpdateCacheInBackground, releaseSpawnedCliUpdateCheckLock } from './autoUpdateNotice';

function writeJson(path: string, value: unknown) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function withUpdateHomeDir<T>(fn: (homeDir: string) => T): T {
  return withTempDirSync('happy-cli-update-', fn);
}

describe('maybeAutoUpdateNotice', () => {
  it('prints a throttled update notice and updates notifiedAt', () => {
    withUpdateHomeDir((homeDir) => {
      const output = captureConsoleText();
      try {
        const cacheDir = join(homeDir, 'cache');
        mkdirSync(cacheDir, { recursive: true });
        const cachePath = join(cacheDir, 'update.json');
        writeJson(cachePath, {
          checkedAt: 1,
          latest: '9.9.9',
          current: '1.0.0',
          runtimeVersion: null,
          invokerVersion: '1.0.0',
          updateAvailable: true,
          notifiedAt: null,
        });

        const spawnDetached = vi.fn();

        maybeAutoUpdateNotice({
          argv: ['start'],
          isTTY: true,
          homeDir,
          cliRootDir: '/repo/apps/cli',
          currentVersion: '1.0.0',
          env: {},
          publicReleaseRing: 'stable',
          nowMs: 100_000,
          spawnDetached,
          notifyIntervalMs: 1000,
          checkIntervalMs: 1000,
        });

        expect(output.text()).toContain('update available');
        expect(spawnDetached).toHaveBeenCalled();

        const updated = JSON.parse(readFileSync(cachePath, 'utf8'));
        expect(updated.notifiedAt).toBe(100_000);
      } finally {
        output.restore();
      }
    });
  });

  it('prints nothing into a terminal the daemon started a session runner in', () => {
    withUpdateHomeDir((homeDir) => {
      const output = captureConsoleText();
      try {
        const cacheDir = join(homeDir, 'cache');
        mkdirSync(cacheDir, { recursive: true });
        writeJson(join(cacheDir, 'update.json'), {
          checkedAt: 1,
          latest: '9.9.9',
          current: '1.0.0',
          runtimeVersion: null,
          invokerVersion: '1.0.0',
          updateAvailable: true,
          notifiedAt: null,
        });
        const spawnDetached = vi.fn();

        maybeAutoUpdateNotice({
          argv: ['claude', '--happy-starting-mode', 'local', '--started-by', 'daemon', '--native-terminal'],
          isTTY: true,
          homeDir,
          cliRootDir: '/repo/apps/cli',
          currentVersion: '1.0.0',
          env: {},
          publicReleaseRing: 'stable',
          nowMs: 100_000,
          spawnDetached,
          notifyIntervalMs: 1000,
          checkIntervalMs: 1000,
        });

        expect(output.text()).toBe('');
        expect(spawnDetached).not.toHaveBeenCalled();
      } finally {
        output.restore();
      }
    });
  });

  it('stays silent right after an update: the running version counts, not the one that asked last', () => {
    withUpdateHomeDir((homeDir) => {
      const output = captureConsoleText();
      try {
        mkdirSync(join(homeDir, 'cache'), { recursive: true });
        // What `self update` leaves behind: its own process is still the old version when it asks again.
        writeJson(join(homeDir, 'cache', 'update.json'), {
          checkedAt: 99_000,
          latest: '0.3.92',
          current: '0.3.91',
          runtimeVersion: null,
          invokerVersion: '0.3.91',
          updateAvailable: true,
          notifiedAt: null,
        });

        maybeAutoUpdateNotice({
          argv: ['status'],
          isTTY: true,
          homeDir,
          cliRootDir: '/repo/apps/cli',
          currentVersion: '0.3.92',
          env: {},
          publicReleaseRing: 'stable',
          nowMs: 100_000,
          spawnDetached: vi.fn(),
        });

        expect(output.lines).toHaveLength(0);
      } finally {
        output.restore();
      }
    });
  });

  it('suppresses an inconsistent cached downgrade even when updateAvailable is stale true', () => {
    withUpdateHomeDir((homeDir) => {
      const output = captureConsoleText();
      try {
        const cacheDir = join(homeDir, 'cache');
        mkdirSync(cacheDir, { recursive: true });
        writeJson(join(cacheDir, 'update.json'), {
          checkedAt: 99_000,
          latest: '0.2.1',
          current: '0.2.10',
          runtimeVersion: null,
          invokerVersion: '0.2.10',
          updateAvailable: true,
          notifiedAt: null,
        });

        maybeAutoUpdateNotice({
          argv: ['claude'],
          isTTY: true,
          homeDir,
          cliRootDir: '/repo/apps/cli',
          currentVersion: '0.2.10',
          env: {},
          publicReleaseRing: 'stable',
          nowMs: 100_000,
          spawnDetached: vi.fn(),
          notifyIntervalMs: 1000,
          checkIntervalMs: 1_000_000,
        });

        expect(output.lines).toHaveLength(0);
      } finally {
        output.restore();
      }
    });
  });

  it('does nothing when update checks are disabled', () => {
    const output = captureConsoleText();
    const spawnDetached = vi.fn();
    try {
      maybeAutoUpdateNotice({
        argv: ['start'],
        isTTY: true,
        homeDir: '/tmp/nowhere',
        cliRootDir: '/repo/apps/cli',
        currentVersion: '0.2.10',
        env: { PIGGERCODE_CLI_UPDATE_CHECK: '0' },
        publicReleaseRing: 'stable',
        nowMs: 100_000,
        spawnDetached,
        notifyIntervalMs: 1000,
        checkIntervalMs: 1000,
      });

      expect(output.lines).toHaveLength(0);
      expect(spawnDetached).not.toHaveBeenCalled();
    } finally {
      output.restore();
    }
  });


  it('prefers the installed package-dist entrypoint for background update checks', () => {
    withUpdateHomeDir((homeDir) => {
      const output = captureConsoleText();
      try {
        const cliRootDir = join(homeDir, 'cli', 'current');
        mkdirSync(join(cliRootDir, 'package-dist'), { recursive: true });
        writeFileSync(join(cliRootDir, 'package-dist', 'index.mjs'), 'export {};\n', 'utf8');
        const cacheDir = join(homeDir, 'cache');
        mkdirSync(cacheDir, { recursive: true });

        const spawnDetached = vi.fn();

        maybeAutoUpdateNotice({
          argv: ['start'],
          isTTY: true,
          homeDir,
          cliRootDir,
          currentVersion: '1.0.0',
          env: {},
          publicReleaseRing: 'stable',
          nowMs: 100_000,
          spawnDetached,
          notifyIntervalMs: 1000,
          checkIntervalMs: 0,
        });

        expect(spawnDetached).toHaveBeenCalledWith({
          script: join(cliRootDir, 'package-dist', 'index.mjs'),
          args: ['self', 'check', '--quiet'],
          cwd: cliRootDir,
          env: expect.objectContaining({ PIGGERCODE_CLI_UPDATE_CHECK_SPAWNED: '1' }),
        });
        expect(output.lines).toHaveLength(0);
      } finally {
        output.restore();
      }
    });
  });
  it('does not crash when spawnDetached throws', () => {
    withUpdateHomeDir((homeDir) => {
      const output = captureConsoleText();
      try {
        expect(() =>
          maybeAutoUpdateNotice({
            argv: ['start'],
            isTTY: true,
            homeDir,
            cliRootDir: '/repo/apps/cli',
            currentVersion: '1.0.0',
            env: {},
            publicReleaseRing: 'stable',
            nowMs: 100_000,
            spawnDetached: () => {
              throw new Error('boom');
            },
            notifyIntervalMs: 1000,
            checkIntervalMs: 0,
          }),
        ).not.toThrow();
      } finally {
        output.restore();
      }
    });
  });

  it('does not spawn background checks for --version invocations', () => {
    const output = captureConsoleText();
    const spawnDetached = vi.fn();

    try {
      withUpdateHomeDir((homeDir) => {
        maybeAutoUpdateNotice({
          argv: ['--version'],
          isTTY: true,
          homeDir,
          cliRootDir: '/repo/apps/cli',
          currentVersion: '1.0.0',
          env: {},
          publicReleaseRing: 'stable',
          nowMs: 100_000,
          spawnDetached,
          notifyIntervalMs: 1000,
          checkIntervalMs: 1000,
        });
      });

      expect(output.lines).toHaveLength(0);
      expect(spawnDetached).not.toHaveBeenCalled();
    } finally {
      output.restore();
    }
  });

  it.each([
    ['existing flag', ['--config', '/path/to/config']],
    ['runtime context', ['--runtime-context', Buffer.from(JSON.stringify({ PIGGERCODE_HOME_DIR: '/sentinel/home' })).toString('base64url')]],
  ] as const)('does not print an update notice for self commands after a %s prefix', (_kind, prefix) => {
    withUpdateHomeDir((homeDir) => {
      const output = captureConsoleText();
      try {
        const cacheDir = join(homeDir, 'cache');
        mkdirSync(cacheDir, { recursive: true });
        const cachePath = join(cacheDir, 'update.json');
        writeJson(cachePath, {
          checkedAt: 99_000,
          latest: '9.9.9',
          current: '1.0.0',
          runtimeVersion: null,
          invokerVersion: '1.0.0',
          updateAvailable: true,
          notifiedAt: null,
        });

        const spawnDetached = vi.fn();

        maybeAutoUpdateNotice({
          argv: [...prefix, 'self', 'check'],
          isTTY: true,
          homeDir,
          cliRootDir: '/repo/apps/cli',
          currentVersion: '1.0.0',
          env: {},
          publicReleaseRing: 'stable',
          nowMs: 100_000,
          spawnDetached,
          notifyIntervalMs: 1000,
          checkIntervalMs: 1_000_000,
        });

        expect(output.lines).toHaveLength(0);
        expect(spawnDetached).not.toHaveBeenCalled();
      } finally {
        output.restore();
      }
    });
  });

  it('does not print an update notice for self commands when argv includes short-flag values', () => {
    withUpdateHomeDir((homeDir) => {
      const output = captureConsoleText();
      try {
        const cacheDir = join(homeDir, 'cache');
        mkdirSync(cacheDir, { recursive: true });
        const cachePath = join(cacheDir, 'update.json');
        writeJson(cachePath, {
          checkedAt: 99_000,
          latest: '9.9.9',
          current: '1.0.0',
          runtimeVersion: null,
          invokerVersion: '1.0.0',
          updateAvailable: true,
          notifiedAt: null,
        });

        const spawnDetached = vi.fn();

        maybeAutoUpdateNotice({
          argv: ['-c', '/path/to/config', 'self', 'check'],
          isTTY: true,
          homeDir,
          cliRootDir: '/repo/apps/cli',
          currentVersion: '1.0.0',
          env: {},
          publicReleaseRing: 'stable',
          nowMs: 100_000,
          spawnDetached,
          notifyIntervalMs: 1000,
          checkIntervalMs: 1_000_000,
        });

        expect(output.lines).toHaveLength(0);
        expect(spawnDetached).not.toHaveBeenCalled();
      } finally {
        output.restore();
      }
    });
  });

  it('does not print an update notice for self commands with leading boolean long flags', () => {
    withUpdateHomeDir((homeDir) => {
      const output = captureConsoleText();
      try {
        const cacheDir = join(homeDir, 'cache');
        mkdirSync(cacheDir, { recursive: true });
        const cachePath = join(cacheDir, 'update.json');
        writeJson(cachePath, {
          checkedAt: 99_000,
          latest: '9.9.9',
          current: '1.0.0',
          runtimeVersion: null,
          invokerVersion: '1.0.0',
          updateAvailable: true,
          notifiedAt: null,
        });

        const spawnDetached = vi.fn();

        maybeAutoUpdateNotice({
          argv: ['--force', 'self', 'check'],
          isTTY: true,
          homeDir,
          cliRootDir: '/repo/apps/cli',
          currentVersion: '1.0.0',
          env: {},
          publicReleaseRing: 'stable',
          nowMs: 100_000,
          spawnDetached,
          notifyIntervalMs: 1000,
          checkIntervalMs: 1_000_000,
        });

        expect(output.lines).toHaveLength(0);
        expect(spawnDetached).not.toHaveBeenCalled();
      } finally {
        output.restore();
      }
    });
  });

  it('does not spawn multiple concurrent background checks', () => {
    withUpdateHomeDir((homeDir) => {
      const cacheDir = join(homeDir, 'cache');
      mkdirSync(cacheDir, { recursive: true });
      const cachePath = join(cacheDir, 'update.json');
      writeJson(cachePath, {
        checkedAt: 1,
        latest: null,
        current: null,
        runtimeVersion: null,
        invokerVersion: null,
        updateAvailable: false,
        notifiedAt: null,
      });

      const spawnDetached = vi.fn();

      maybeAutoUpdateNotice({
        argv: ['start'],
        isTTY: true,
        homeDir,
        cliRootDir: '/repo/apps/cli',
        currentVersion: '1.0.0',
        env: { PIGGERCODE_CLI_UPDATE_CHECK_LOCK_TTL_MS: '60000' },
        publicReleaseRing: 'stable',
        nowMs: 100_000,
        spawnDetached,
        notifyIntervalMs: 1000,
        checkIntervalMs: 1000,
      });
      maybeAutoUpdateNotice({
        argv: ['start'],
        isTTY: true,
        homeDir,
        cliRootDir: '/repo/apps/cli',
        currentVersion: '1.0.0',
        env: { PIGGERCODE_CLI_UPDATE_CHECK_LOCK_TTL_MS: '60000' },
        publicReleaseRing: 'stable',
        nowMs: 100_001,
        spawnDetached,
        notifyIntervalMs: 1000,
        checkIntervalMs: 1000,
      });

      expect(spawnDetached).toHaveBeenCalledTimes(1);
    });
  });

  it('lets the next check run as soon as the spawned check has finished, but never while it runs', () => {
    withUpdateHomeDir((homeDir) => {
      const spawnedEnvs: NodeJS.ProcessEnv[] = [];
      // "Check now": the daily interval does not hold it back, only a check still running does.
      const checkNow = () => maybeRefreshCliUpdateCacheInBackground({
        homeDir,
        cliRootDir: '/repo/apps/cli',
        env: {},
        publicReleaseRing: 'stable',
        checkIntervalMs: 0,
        spawnDetached: ({ env }) => { spawnedEnvs.push(env); },
      });

      checkNow();
      checkNow();
      expect(spawnedEnvs).toHaveLength(1);

      // A check that started later than this one (after the lock expired) is not this one's to end.
      releaseSpawnedCliUpdateCheckLock({ homeDir, publicReleaseRing: 'stable', env: { PIGGERCODE_CLI_UPDATE_CHECK_LOCK_ACQUIRED_AT: '1' } });
      checkNow();
      expect(spawnedEnvs).toHaveLength(1);

      // The spawned `self check` ends (looked the release up, or failed offline) and gives the lock back.
      releaseSpawnedCliUpdateCheckLock({ homeDir, publicReleaseRing: 'stable', env: spawnedEnvs[0]! });
      checkNow();
      expect(spawnedEnvs).toHaveLength(2);
    });
  });

  it('gives the lock back at once when the check could not be started', () => {
    withUpdateHomeDir((homeDir) => {
      const attempts: number[] = [];
      const checkNow = (started: boolean) => maybeRefreshCliUpdateCacheInBackground({
        homeDir,
        cliRootDir: '/repo/apps/cli',
        env: {},
        publicReleaseRing: 'stable',
        checkIntervalMs: 0,
        // The real launcher never throws: it reports a launch that failed.
        spawnDetached: () => { attempts.push(attempts.length); return { started, admission: null }; },
      });

      checkNow(false);
      checkNow(true);
      expect(attempts).toHaveLength(2);
    });
  });

  it('scopes update cache + background checks by public release ring (dev lane)', () => {
    withUpdateHomeDir((homeDir) => {
      const output = captureConsoleText();
      try {
        const cacheDir = join(homeDir, 'cache');
        mkdirSync(cacheDir, { recursive: true });
        const cachePath = join(cacheDir, 'update.dev.json');
        writeJson(cachePath, {
          checkedAt: 1,
          latest: '9.9.9-dev.1',
          current: '1.0.0-dev.0',
          runtimeVersion: null,
          invokerVersion: '1.0.0-dev.0',
          updateAvailable: true,
          notifiedAt: null,
        });

        const spawnDetached = vi.fn();

        maybeAutoUpdateNotice({
          argv: ['start'],
          isTTY: true,
          homeDir,
          cliRootDir: '/repo/apps/cli',
          currentVersion: '1.0.0',
          env: {},
          publicReleaseRing: 'publicdev',
          nowMs: 100_000,
          spawnDetached,
          notifyIntervalMs: 1000,
          checkIntervalMs: 0,
        });

        expect(output.text()).toContain('update available');
        expect(spawnDetached).toHaveBeenCalledWith(expect.objectContaining({
          args: expect.arrayContaining(['self', 'check', '--quiet', '--dev']),
        }));
      } finally {
        output.restore();
      }
    });
  });
});
