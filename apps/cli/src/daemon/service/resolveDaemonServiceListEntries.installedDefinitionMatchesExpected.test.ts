import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';

const { ensureJavaScriptRuntimeExecutableMock } = vi.hoisted(() => ({
  ensureJavaScriptRuntimeExecutableMock: vi.fn(async () => '/managed/node'),
}));

describe('resolveDaemonServiceListEntries', () => {
  const envScope = createEnvKeyScope([
    'PIGGERCODE_HOME_DIR',
    'PIGGERCODE_ACTIVE_SERVER_ID',
    'PIGGERCODE_PUBLIC_RELEASE_CHANNEL',
    'PIGGERCODE_DAEMON_SERVICE_BUNDLE_ID',
    'PIGGERCODE_DAEMON_SERVICE_MANAGED_BY',
    'PIGGERCODE_DAEMON_SERVICE_NODE_PATH',
    'PIGGERCODE_DAEMON_SERVICE_ENTRY_PATH',
    'PIGGERCODE_JS_RUNTIME_PATH',
    'PIGGERCODE_MANAGED_NODE_BIN',
    'PIGGERCODE_NODE_PATH',
    'PATH',
  ]);

  afterEach(() => {
    envScope.restore();
    vi.doUnmock('@/runtime/js/ensureJavaScriptRuntimeExecutable');
    vi.doUnmock('./discoverInstalledDaemonServiceEntries');
    ensureJavaScriptRuntimeExecutableMock.mockReset();
    ensureJavaScriptRuntimeExecutableMock.mockResolvedValue('/managed/node');
    vi.resetModules();
  });

  it.each([
    { platform: 'linux', bundleId: undefined },
    { platform: 'linux', bundleId: 'dev.piggercode.app' },
    { platform: 'darwin', bundleId: 'dev.piggercode.app' },
  ] as const)('matches an installed default-following service after shell PATH changes ($platform, bundle=$bundleId)', async ({ platform, bundleId }) => {
    await withTempDir('happier-daemon-service-list-managed-default-shim-', async (userHomeDir) => {
      const happierHomeDir = join(userHomeDir, '.piggercode');
      const managedBinDir = join(happierHomeDir, 'bin');
      const defaultShimPath = join(managedBinDir, 'piggercode');
      const previewShimPath = join(managedBinDir, 'hprev');
      mkdirSync(managedBinDir, { recursive: true });
      writeFileSync(defaultShimPath, '#!/bin/sh\n', 'utf8');
      writeFileSync(previewShimPath, '#!/bin/sh\n', 'utf8');
      writeFileSync(join(happierHomeDir, 'default-cli-release-channel.json'), '{"releaseChannel":"preview"}\n', 'utf8');

      envScope.patch({
        PIGGERCODE_HOME_DIR: happierHomeDir,
        PIGGERCODE_ACTIVE_SERVER_ID: 'cloud',
        PIGGERCODE_PUBLIC_RELEASE_CHANNEL: 'preview',
        PIGGERCODE_DAEMON_SERVICE_BUNDLE_ID: undefined,
        PIGGERCODE_DAEMON_SERVICE_MANAGED_BY: undefined,
        PATH: '/opt/install-shell/bin:/usr/bin:/bin',
      });
      vi.resetModules();

      const [{ planDaemonServiceInstall }, { resolveDaemonServiceListEntries }, { previewDaemonServiceInstall }] = await Promise.all([
        import('./plan'),
        import('./cli'),
        import('./installer'),
      ]);

      const runtime = {
        platform,
        channel: 'preview' as const,
        targetMode: 'default-following' as const,
        instanceId: 'cloud',
        activeServerId: 'cloud',
        uid: 1000,
        userHomeDir,
        happierHomeDir,
        serverUrl: 'https://example.test',
        webappUrl: 'https://app.example.test',
        publicServerUrl: 'https://example.test',
        nodePath: previewShimPath,
        entryPath: '',
      };

      const expectedPlan = planDaemonServiceInstall({
        platform,
        mode: 'user',
        bundleId,
        channel: runtime.channel,
        targetMode: 'default-following',
        instanceId: runtime.instanceId,
        userHomeDir: runtime.userHomeDir,
        happierHomeDir: runtime.happierHomeDir,
        serverUrl: runtime.serverUrl,
        webappUrl: runtime.webappUrl,
        publicServerUrl: runtime.publicServerUrl,
        nodePath: defaultShimPath,
        entryPath: '',
        uid: runtime.uid,
      });

      const expectedServicePath = expectedPlan.files[0]?.path ?? '';
      mkdirSync(dirname(expectedServicePath), { recursive: true });
      writeFileSync(expectedServicePath, expectedPlan.files[0]?.content ?? '', 'utf8');

      envScope.patch({ PATH: '/opt/login shell/bin:/usr/bin:/bin' });

      const reinstall = await previewDaemonServiceInstall({ ...runtime, mode: 'user', nodePath: defaultShimPath });
      expect(reinstall.exactTargetMatchesExpectedDefinition).toBe(true);

      const entries = await resolveDaemonServiceListEntries(runtime, { mode: 'user' });
      const defaultEntry = entries.find((entry) => entry.path === expectedServicePath) ?? null;
      expect(defaultEntry).not.toBeNull();
      expect(defaultEntry?.installedDefinitionMatchesExpected).toBe(true);
    });
  });

  it.each([
    { asks: 'the version an update replaced', entryVersion: '1.0.0', explicitNodePath: undefined },
    { asks: 'a CLI told to use another program', entryVersion: '1.1.0', explicitNodePath: '/opt/other/piggercode' },
  ])('finds nothing to repair in a service that runs the current version as a script, when $asks looks', async ({ entryVersion, explicitNodePath }) => {
    await withTempDir('happier-daemon-service-list-script-form-', async (userHomeDir) => {
      const happierHomeDir = join(userHomeDir, '.piggercode');
      const script = (version: string) => join(happierHomeDir, 'cli', 'versions', version, 'package-dist', 'index.mjs');
      const ownNode = join(happierHomeDir, 'tools', 'js-runtime', 'current', 'bin', 'happier-js-runtime');
      for (const file of [
        script('1.0.0'), script('1.1.0'), ownNode,
        join(happierHomeDir, 'tools', 'js-runtime', 'current', 'runtime', 'bin', 'node'),
        join(happierHomeDir, 'bin', 'piggercode'),
      ]) {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, '#!/bin/sh\n', { encoding: 'utf8', mode: 0o755 });
      }
      writeFileSync(join(happierHomeDir, 'cli', 'current.version'), '1.1.0\n', 'utf8');

      envScope.patch({
        PIGGERCODE_HOME_DIR: happierHomeDir,
        PIGGERCODE_ACTIVE_SERVER_ID: 'cloud',
        PIGGERCODE_PUBLIC_RELEASE_CHANNEL: 'stable',
        PIGGERCODE_DAEMON_SERVICE_BUNDLE_ID: undefined,
        PIGGERCODE_DAEMON_SERVICE_MANAGED_BY: undefined,
        PIGGERCODE_DAEMON_SERVICE_NODE_PATH: explicitNodePath,
        PIGGERCODE_DAEMON_SERVICE_ENTRY_PATH: undefined,
        PIGGERCODE_JS_RUNTIME_PATH: undefined,
        PIGGERCODE_MANAGED_NODE_BIN: undefined,
        PIGGERCODE_NODE_PATH: undefined,
      });
      vi.resetModules();
      const [{ planDaemonServiceInstall }, { resolveDaemonServiceListEntries }, { buildBackgroundServiceRepairPlan }] = await Promise.all([
        import('./plan'),
        import('./cli'),
        import('@/diagnostics/backgroundServiceRepair/buildBackgroundServiceRepairPlan'),
      ]);
      const urls = { serverUrl: 'https://example.test', webappUrl: 'https://app.example.test', publicServerUrl: 'https://example.test' };
      const runtime = {
        platform: 'linux' as const, channel: 'stable' as const, targetMode: 'default-following' as const,
        instanceId: 'cloud', activeServerId: 'cloud', uid: 1000, userHomeDir, happierHomeDir, ...urls,
        nodePath: explicitNodePath ?? ownNode, entryPath: explicitNodePath ? '' : script(entryVersion),
      };
      const installed = planDaemonServiceInstall({
        platform: 'linux', mode: 'user', channel: 'stable', targetMode: 'default-following', instanceId: 'cloud', uid: 1000,
        userHomeDir, happierHomeDir, ...urls, nodePath: ownNode, entryPath: script('1.1.0'),
      }).files[0]!;
      mkdirSync(dirname(installed.path), { recursive: true });
      writeFileSync(installed.path, installed.content, 'utf8');

      const entries = await resolveDaemonServiceListEntries(runtime, { mode: 'user' });

      expect(entries.map((entry) => entry.installedDefinitionMatchesExpected)).toEqual([true]);
      expect(buildBackgroundServiceRepairPlan({
        services: entries, currentReleaseChannel: 'stable', currentServerId: 'cloud', currentServerUrl: urls.serverUrl, preferredMode: 'user',
      }).actions).toEqual([]);
    });
  });

  it('reports when the installed default-following systemd unit does not match the expected contents', async () => {
    await withTempDir('happier-daemon-service-list-definition-match-', async (userHomeDir) => {
      const happierHomeDir = join(userHomeDir, '.piggercode');
      mkdirSync(happierHomeDir, { recursive: true });

      envScope.patch({
        PIGGERCODE_HOME_DIR: happierHomeDir,
        PIGGERCODE_ACTIVE_SERVER_ID: 'cloud',
        PIGGERCODE_PUBLIC_RELEASE_CHANNEL: 'stable',
      });
      vi.resetModules();

      const [{ planDaemonServiceInstall }, { resolveDaemonServiceListEntries }] = await Promise.all([
        import('./plan'),
        import('./cli'),
      ]);

      const runtime = {
        platform: 'linux' as const,
        channel: 'stable' as const,
        targetMode: 'default-following' as const,
        instanceId: 'cloud',
        activeServerId: 'cloud',
        uid: 1000,
        userHomeDir,
        happierHomeDir,
        serverUrl: 'https://example.test',
        webappUrl: 'https://app.example.test',
        publicServerUrl: 'https://example.test',
        nodePath: '/usr/bin/node',
        entryPath: '/opt/happier/index.mjs',
      };

      const expectedPlan = planDaemonServiceInstall({
        platform: 'linux',
        mode: 'user',
        channel: runtime.channel,
        targetMode: 'default-following',
        instanceId: runtime.instanceId,
        userHomeDir: runtime.userHomeDir,
        happierHomeDir: runtime.happierHomeDir,
        serverUrl: runtime.serverUrl,
        webappUrl: runtime.webappUrl,
        publicServerUrl: runtime.publicServerUrl,
        nodePath: runtime.nodePath,
        entryPath: runtime.entryPath,
        uid: runtime.uid,
      });

      const plannedFile = expectedPlan.files[0];
      expect(plannedFile).toBeTruthy();

      const expectedServicePath = plannedFile?.path ?? '';
      const expectedServiceContents = plannedFile?.content ?? '';
      expect(expectedServicePath).toMatch(/piggercode-daemon\.default\.service$/u);

      const installedServiceContents = expectedServiceContents
        .replaceAll(/^ManagedOOMPreference=.*\n/gmu, '');
      mkdirSync(dirname(expectedServicePath), { recursive: true });
      writeFileSync(expectedServicePath, installedServiceContents, 'utf8');

      const entries = await resolveDaemonServiceListEntries(runtime, { mode: 'user' });
      const defaultEntry = entries.find((entry) => entry.path === expectedServicePath) ?? null;
      expect(defaultEntry).not.toBeNull();
      expect(defaultEntry?.installedDefinitionMatchesExpected).toBe(false);
    });
  });

  it('does not bootstrap the managed js runtime when a Windows default-following scheduled task wrapper is missing', async () => {
    await withTempDir('happier-daemon-service-list-windows-wrapper-missing-', async (hostHomeDir) => {
      const userHomeDir = 'C:\\Users\\tester';
      const happierHomeDir = 'C:\\Users\\tester\\.piggercode';
      const expectedWrapperPath = 'C:\\Users\\tester\\.piggercode\\services\\piggercode-daemon.default.ps1';

      envScope.patch({
        PIGGERCODE_HOME_DIR: join(hostHomeDir, '.piggercode'),
        PIGGERCODE_ACTIVE_SERVER_ID: 'default',
        PIGGERCODE_PUBLIC_RELEASE_CHANNEL: 'preview',
      });
      vi.resetModules();
      vi.doMock('@/runtime/js/ensureJavaScriptRuntimeExecutable', () => ({
        ensureJavaScriptRuntimeExecutable: ensureJavaScriptRuntimeExecutableMock,
      }));
      vi.doMock('./discoverInstalledDaemonServiceEntries', async (importOriginal) => {
        const actual = await importOriginal<typeof import('./discoverInstalledDaemonServiceEntries')>();
        return {
          ...actual,
          discoverInstalledDaemonServiceEntries: async () => [{
            serverId: 'default',
            name: 'Default background service',
            installed: true,
            path: expectedWrapperPath,
            platform: 'win32',
            mode: 'user',
            happierHomeDir,
            releaseChannel: 'preview',
            label: 'PiggerCode\\piggercode-daemon.default',
            targetMode: 'default-following',
          }],
        };
      });

      const [{ planDaemonServiceInstall }, { resolveDaemonServiceListEntries }] = await Promise.all([
        import('./plan'),
        import('./cli'),
      ]);

      const runtime = {
        platform: 'win32' as const,
        channel: 'preview' as const,
        targetMode: 'default-following' as const,
        instanceId: 'default',
        activeServerId: 'default',
        uid: null,
        userHomeDir,
        happierHomeDir,
        serverUrl: 'http://127.0.0.1:3005',
        webappUrl: 'http://127.0.0.1:3005',
        publicServerUrl: 'http://127.0.0.1:3005',
        nodePath: 'C:\\Program Files\\nodejs\\node.exe',
        entryPath: 'C:\\Users\\tester\\.piggercode\\cli-preview\\current\\package-dist\\index.mjs',
      };

      const expectedPlan = planDaemonServiceInstall({
        platform: 'win32',
        mode: 'user',
        channel: runtime.channel,
        targetMode: 'default-following',
        instanceId: runtime.instanceId,
        userHomeDir: runtime.userHomeDir,
        happierHomeDir: runtime.happierHomeDir,
        serverUrl: runtime.serverUrl,
        webappUrl: runtime.webappUrl,
        publicServerUrl: runtime.publicServerUrl,
        nodePath: runtime.nodePath,
        entryPath: runtime.entryPath,
        uid: undefined,
      });

      const expectedServicePath = expectedPlan.files[0]?.path ?? '';
      expect(expectedServicePath).toBe(expectedWrapperPath);

      const entries = await resolveDaemonServiceListEntries(runtime, { mode: 'user' });
      const defaultEntry = entries.find((entry) => entry.path === expectedServicePath) ?? null;
      expect(defaultEntry).not.toBeNull();
      expect(defaultEntry?.installedDefinitionMatchesExpected).toBe(false);
      expect(ensureJavaScriptRuntimeExecutableMock).not.toHaveBeenCalled();
    });
  });
});
