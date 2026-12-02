import { afterEach, describe, expect, it, vi } from 'vitest';

const {
  installVersionedPayloadMock,
  maybeRunVersionGatedRuntimeMigrationMock,
  quiesceInstalledCliWindowsPayloadOwnersMock,
  resolveInstalledFirstPartyComponentPathsMock,
  migrationEnvSnapshots,
} = vi.hoisted(() => ({
  installVersionedPayloadMock: vi.fn(async () => ({
    currentVersionId: '1.2.3',
    previousVersionId: null,
    hadLegacyCurrentInstallWithoutVersionMarkers: false,
  })),
  maybeRunVersionGatedRuntimeMigrationMock: vi.fn(async (_params: unknown) => {
    migrationEnvSnapshots.push({
      PIGGERCODE_DAEMON_SERVICE_CHANNEL: process.env.PIGGERCODE_DAEMON_SERVICE_CHANNEL,
      PIGGERCODE_PUBLIC_RELEASE_CHANNEL: process.env.PIGGERCODE_PUBLIC_RELEASE_CHANNEL,
      PIGGERCODE_DAEMON_SERVICE_NODE_PATH: process.env.PIGGERCODE_DAEMON_SERVICE_NODE_PATH,
      PIGGERCODE_DAEMON_SERVICE_ENTRY_PATH: process.env.PIGGERCODE_DAEMON_SERVICE_ENTRY_PATH,
    });
    return false;
  }),
  quiesceInstalledCliWindowsPayloadOwnersMock: vi.fn(async (_params: unknown) => undefined),
  resolveInstalledFirstPartyComponentPathsMock: vi.fn(() => ({
    installRoot: '/home/test/.piggercode/cli-preview',
    currentPath: '/home/test/.piggercode/cli-preview/current',
    previousPath: '/home/test/.piggercode/cli-preview/previous',
    versionsDir: '/home/test/.piggercode/cli-preview/versions',
    binaryPath: '/home/test/.piggercode/cli-preview/current/happier',
    nodeEntrypointPath: '/home/test/.piggercode/cli-preview/current/package-dist/index.mjs',
    shimPaths: ['/home/test/.piggercode/bin/hprev'],
  })),
  migrationEnvSnapshots: [] as Array<Record<string, string | undefined>>,
}));

vi.mock('@piggercode/cli-common/firstPartyRuntime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@piggercode/cli-common/firstPartyRuntime')>();
  return {
    ...actual,
    installVersionedPayload: installVersionedPayloadMock,
    resolveInstalledFirstPartyComponentPaths: resolveInstalledFirstPartyComponentPathsMock,
  };
});

vi.mock('./self/maybeRunVersionGatedRuntimeMigration', () => ({
  maybeRunVersionGatedRuntimeMigration: (params: unknown) => maybeRunVersionGatedRuntimeMigrationMock(params),
}));

vi.mock('@/cli/runtime/update/quiesceInstalledCliWindowsPayloadOwners', () => ({
  quiesceInstalledCliWindowsPayloadOwners: (params: unknown) => quiesceInstalledCliWindowsPayloadOwnersMock(params),
}));

describe('piggercode self __install-payload', () => {
  afterEach(() => {
    maybeRunVersionGatedRuntimeMigrationMock.mockReset();
    maybeRunVersionGatedRuntimeMigrationMock.mockImplementation(async (_params: unknown) => {
      migrationEnvSnapshots.push({
        PIGGERCODE_DAEMON_SERVICE_CHANNEL: process.env.PIGGERCODE_DAEMON_SERVICE_CHANNEL,
        PIGGERCODE_PUBLIC_RELEASE_CHANNEL: process.env.PIGGERCODE_PUBLIC_RELEASE_CHANNEL,
        PIGGERCODE_DAEMON_SERVICE_NODE_PATH: process.env.PIGGERCODE_DAEMON_SERVICE_NODE_PATH,
        PIGGERCODE_DAEMON_SERVICE_ENTRY_PATH: process.env.PIGGERCODE_DAEMON_SERVICE_ENTRY_PATH,
      });
      return false;
    });
    quiesceInstalledCliWindowsPayloadOwnersMock.mockReset();
    quiesceInstalledCliWindowsPayloadOwnersMock.mockImplementation(async (_params: unknown) => undefined);
    resolveInstalledFirstPartyComponentPathsMock.mockReset();
    resolveInstalledFirstPartyComponentPathsMock.mockReturnValue({
      installRoot: '/home/test/.piggercode/cli-preview',
      currentPath: '/home/test/.piggercode/cli-preview/current',
      previousPath: '/home/test/.piggercode/cli-preview/previous',
      versionsDir: '/home/test/.piggercode/cli-preview/versions',
      binaryPath: '/home/test/.piggercode/cli-preview/current/happier',
      nodeEntrypointPath: '/home/test/.piggercode/cli-preview/current/package-dist/index.mjs',
      shimPaths: ['/home/test/.piggercode/bin/hprev'],
    });
    migrationEnvSnapshots.length = 0;
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('promotes an extracted first-party payload through the shared runtime installer', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    try {
      const { handleSelfCliCommand } = await import('./self');
      await handleSelfCliCommand({
        args: ['self', '__install-payload', '--component', 'happier-cli', '--payload-root', '/tmp/payload', '--version', '1.2.3'],
        rawArgv: ['happier', 'self', '__install-payload', '--component', 'happier-cli', '--payload-root', '/tmp/payload', '--version', '1.2.3'],
        terminalRuntime: null,
      });

      expect(installVersionedPayloadMock).toHaveBeenCalledWith({
        channel: 'stable',
        componentId: 'happier-cli',
        payloadRoot: '/tmp/payload',
        payloadRootAlreadyFiltered: true,
        processEnv: process.env,
        versionId: '1.2.3',
        selectAsDefaultReleaseChannel: true,
        resolveProtectedVersionIds: expect.any(Function),
      });
      expect(quiesceInstalledCliWindowsPayloadOwnersMock).toHaveBeenCalledWith({
        channel: 'stable',
        processEnv: process.env,
      });
      expect(maybeRunVersionGatedRuntimeMigrationMock).toHaveBeenCalledWith({
        fromVersion: null,
        toVersion: '1.2.3',
        hadLegacyCurrentInstallWithoutVersionMarkers: false,
        argv: ['repair'],
        commandPath: 'piggercode doctor',
        forceNonInteractive: true,
      });
    } finally {
      logSpy.mockRestore();
    }
  });

  it('forwards the publicdev release ring when payload promotion is scoped to the dev lane', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    try {
      const { handleSelfCliCommand } = await import('./self');
      await handleSelfCliCommand({
        args: ['self', '__install-payload', '--component', 'happier-cli', '--payload-root', '/tmp/payload', '--version', '1.2.3-dev.4', '--channel', 'publicdev'],
        rawArgv: ['hdev', 'self', '__install-payload', '--component', 'happier-cli', '--payload-root', '/tmp/payload', '--version', '1.2.3-dev.4', '--channel', 'publicdev'],
        terminalRuntime: null,
      });

      expect(installVersionedPayloadMock).toHaveBeenCalledWith({
        channel: 'publicdev',
        componentId: 'happier-cli',
        payloadRoot: '/tmp/payload',
        payloadRootAlreadyFiltered: true,
        processEnv: process.env,
        versionId: '1.2.3-dev.4',
        selectAsDefaultReleaseChannel: true,
        resolveProtectedVersionIds: expect.any(Function),
      });
      expect(quiesceInstalledCliWindowsPayloadOwnersMock).toHaveBeenCalledWith({
        channel: 'publicdev',
        processEnv: process.env,
      });
      expect(maybeRunVersionGatedRuntimeMigrationMock).toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
    }
  });

  it('runs migration against the installed preview runtime instead of the staged payload context', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const previousChannel = process.env.PIGGERCODE_DAEMON_SERVICE_CHANNEL;
    const previousPublicReleaseChannel = process.env.PIGGERCODE_PUBLIC_RELEASE_CHANNEL;
    const previousNodePath = process.env.PIGGERCODE_DAEMON_SERVICE_NODE_PATH;
    const previousEntryPath = process.env.PIGGERCODE_DAEMON_SERVICE_ENTRY_PATH;
    process.env.PIGGERCODE_DAEMON_SERVICE_CHANNEL = 'stable';
    process.env.PIGGERCODE_PUBLIC_RELEASE_CHANNEL = 'stable';
    process.env.PIGGERCODE_DAEMON_SERVICE_NODE_PATH = '/old/runtime';
    process.env.PIGGERCODE_DAEMON_SERVICE_ENTRY_PATH = '/old/entry';

    try {
      const { handleSelfCliCommand } = await import('./self');
      await handleSelfCliCommand({
        args: ['self', '__install-payload', '--component', 'happier-cli', '--payload-root', '/tmp/payload', '--version', '1.2.3-preview.4', '--channel', 'preview'],
        rawArgv: ['hprev', 'self', '__install-payload', '--component', 'happier-cli', '--payload-root', '/tmp/payload', '--version', '1.2.3-preview.4', '--channel', 'preview'],
        terminalRuntime: null,
      });

      expect(migrationEnvSnapshots).toContainEqual({
        PIGGERCODE_DAEMON_SERVICE_CHANNEL: 'preview',
        PIGGERCODE_PUBLIC_RELEASE_CHANNEL: 'preview',
        PIGGERCODE_DAEMON_SERVICE_NODE_PATH: '/home/test/.piggercode/cli-preview/current/happier',
        PIGGERCODE_DAEMON_SERVICE_ENTRY_PATH: '',
      });
      expect(process.env.PIGGERCODE_DAEMON_SERVICE_CHANNEL).toBe('stable');
      expect(process.env.PIGGERCODE_PUBLIC_RELEASE_CHANNEL).toBe('stable');
      expect(process.env.PIGGERCODE_DAEMON_SERVICE_NODE_PATH).toBe('/old/runtime');
      expect(process.env.PIGGERCODE_DAEMON_SERVICE_ENTRY_PATH).toBe('/old/entry');
    } finally {
      if (previousChannel === undefined) {
        delete process.env.PIGGERCODE_DAEMON_SERVICE_CHANNEL;
      } else {
        process.env.PIGGERCODE_DAEMON_SERVICE_CHANNEL = previousChannel;
      }
      if (previousPublicReleaseChannel === undefined) {
        delete process.env.PIGGERCODE_PUBLIC_RELEASE_CHANNEL;
      } else {
        process.env.PIGGERCODE_PUBLIC_RELEASE_CHANNEL = previousPublicReleaseChannel;
      }
      if (previousNodePath === undefined) {
        delete process.env.PIGGERCODE_DAEMON_SERVICE_NODE_PATH;
      } else {
        process.env.PIGGERCODE_DAEMON_SERVICE_NODE_PATH = previousNodePath;
      }
      if (previousEntryPath === undefined) {
        delete process.env.PIGGERCODE_DAEMON_SERVICE_ENTRY_PATH;
      } else {
        process.env.PIGGERCODE_DAEMON_SERVICE_ENTRY_PATH = previousEntryPath;
      }
      logSpy.mockRestore();
    }
  });

  it('skips post-promotion runtime migration when the installer owns repair', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const previousSkipMigration = process.env.PIGGERCODE_CLI_SKIP_INSTALL_PAYLOAD_MIGRATION;
    process.env.PIGGERCODE_CLI_SKIP_INSTALL_PAYLOAD_MIGRATION = '1';

    try {
      const { handleSelfCliCommand } = await import('./self');
      await handleSelfCliCommand({
        args: ['self', '__install-payload', '--component', 'happier-cli', '--payload-root', '/tmp/payload', '--version', '1.2.3-preview.4', '--channel', 'preview'],
        rawArgv: ['hprev', 'self', '__install-payload', '--component', 'happier-cli', '--payload-root', '/tmp/payload', '--version', '1.2.3-preview.4', '--channel', 'preview'],
        terminalRuntime: null,
      });

      expect(installVersionedPayloadMock).toHaveBeenCalledWith({
        channel: 'preview',
        componentId: 'happier-cli',
        payloadRoot: '/tmp/payload',
        payloadRootAlreadyFiltered: true,
        processEnv: process.env,
        versionId: '1.2.3-preview.4',
        selectAsDefaultReleaseChannel: true,
        resolveProtectedVersionIds: expect.any(Function),
      });
      expect(maybeRunVersionGatedRuntimeMigrationMock).not.toHaveBeenCalled();
    } finally {
      if (previousSkipMigration === undefined) {
        delete process.env.PIGGERCODE_CLI_SKIP_INSTALL_PAYLOAD_MIGRATION;
      } else {
        process.env.PIGGERCODE_CLI_SKIP_INSTALL_PAYLOAD_MIGRATION = previousSkipMigration;
      }
      logSpy.mockRestore();
    }
  });

});
