import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveRelayRuntimeDefaults } from '../firstPartyRuntime/relayRuntime.js';
import { createRelayHostEngine } from './relayHostEngine.js';

const computer = vi.hoisted(() => ({
  homeDir: '',
  refusedRestarts: 0,
  hasUserSession: true,
  /** What a relay does once it listens; the service manager calls it for every accepted restart. */
  relayStarted: null as (() => void) | null,
}));

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  homedir: () => computer.homeDir,
}));

// The service manager of the computer the test runs on stays out of it.
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawnSync: (command: string, args: readonly string[]) => {
    if (command === 'systemctl' && !computer.hasUserSession) return { status: 1, stdout: '', stderr: 'Failed to connect to bus: No such file or directory' };
    const refused = args.includes('restart') && computer.refusedRestarts > 0;
    if (refused) computer.refusedRestarts -= 1;
    else if (args.includes('restart')) computer.relayStarted?.();
    return refused ? { status: 1, stdout: '', stderr: 'Job failed' } : { status: 0, stdout: '', stderr: '' };
  },
}));

describe('RelayHostEngine: the settings of an installed relay', () => {
  const originalPlatform = process.platform;
  const target = { target: { kind: 'local' }, mode: 'user', channel: 'stable' } as const;
  const unexpected = async (): Promise<never> => {
    throw new Error('nothing here is remote');
  };
  const engineWith = (localInstallPolicy: Readonly<{ runServiceCommands: boolean; skipHealthCheck: boolean }>) => createRelayHostEngine({
    localInstallPolicy,
    resolveRemoteReleaseTarget: unexpected,
    runRemoteText: unexpected,
    copyLocalDirectoryToRemote: unexpected,
    installRemoteComponent: unexpected,
  });
  const engine = engineWith({ runServiceCommands: false, skipHealthCheck: true });

  const relayBinary = (): string => join(computer.homeDir, 'payload', 'happier-server');
  const servicesDir = (): string => join(computer.homeDir, '.config', 'systemd', 'user');
  const serviceFiles = async (): Promise<Record<string, string>> => {
    const names = (await readdir(servicesDir())).sort();
    return Object.fromEntries(await Promise.all(
      names.map(async (name) => [name, await readFile(join(servicesDir(), name), 'utf8')] as const),
    ));
  };

  /** The installed relay came up: it leaves the mark that its service definition asks for. */
  const relayStarted = (): void => {
    const settings = readFileSync(join(servicesDir(), 'happier-server.env'), 'utf8');
    const read = (name: string): string => new RegExp(`${name}="?([^"\\n]+)`, 'u').exec(settings)?.[1] ?? '';
    writeFileSync(
      read('PIGGERCODE_SERVER_STARTUP_RECEIPT_PATH'),
      JSON.stringify({ nonce: read('PIGGERCODE_SERVER_STARTUP_RECEIPT_NONCE'), pid: process.pid }),
    );
  };

  /** A relay installed and answering at `port`; somebody then changes its settings to a port where nothing answers. */
  async function withEditedSettings(run: (relay: Readonly<{ port: number; settingsPath: string }>) => Promise<void>): Promise<void> {
    const relay = createServer((_request, response) => {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ ok: true, version: '0.0.0' }));
    });
    await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
    const { port } = relay.address() as AddressInfo;
    vi.stubEnv('PIGGERCODE_RELAY_HOST_LOCAL_HEALTHCHECK_TIMEOUT_MS', '1500');
    try {
      await engine.installOrUpdate({ ...target, selfHostRelayBinaryOverride: relayBinary(), env: { PORT: String(port) } });
      const { configDir } = resolveRelayRuntimeDefaults({ platform: 'linux', mode: 'user', homeDir: computer.homeDir });
      const settingsPath = join(configDir, 'server.env');
      const settings = await readFile(settingsPath, 'utf8');
      await writeFile(settingsPath, settings.replace(`PORT=${port}`, 'PORT=43216'));
      await run({ port, settingsPath });
    } finally {
      await new Promise((resolve) => relay.close(resolve));
    }
  }

  /** The next installation as a person runs it: through the service manager. */
  const update = async (params: Readonly<{ skipHealthCheck: boolean; channel?: 'stable' | 'preview' }>) => {
    const programs = join(computer.homeDir, 'programs');
    await mkdir(programs, { recursive: true });
    await writeFile(join(programs, 'systemctl'), '#!/bin/sh\n', { mode: 0o755 });
    vi.stubEnv('PATH', programs);
    return await engineWith({ runServiceCommands: true, skipHealthCheck: params.skipHealthCheck })
      .installOrUpdate({ ...target, channel: params.channel ?? 'stable', selfHostRelayBinaryOverride: relayBinary() });
  };

  beforeEach(async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    computer.refusedRestarts = 0;
    computer.hasUserSession = true;
    computer.relayStarted = null;
    computer.homeDir = await mkdtemp(join(tmpdir(), 'relay-installed-settings-'));
    await mkdir(join(computer.homeDir, 'payload'));
    await writeFile(relayBinary(), '#!/bin/sh\n');
    await engine.installOrUpdate({ ...target, selfHostRelayBinaryOverride: relayBinary(), env: { PORT: '43215' } });
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    Object.defineProperty(process, 'platform', { value: originalPlatform });
    await rm(computer.homeDir, { recursive: true, force: true });
  });

  // A system-wide relay belongs to root; `piggercode doctor` and `relay host status` also run without it.
  it.skipIf(process.getuid?.() === 0)('still tells a user who cannot read them where the relay listens', async () => {
    const { configDir } = resolveRelayRuntimeDefaults({ platform: 'linux', mode: 'user', homeDir: computer.homeDir });
    await chmod(configDir, 0o000);
    try {
      await expect(engine.readStatus(target)).resolves.toMatchObject({ installed: true, baseUrl: 'http://127.0.0.1:43215' });
    } finally {
      await chmod(configDir, 0o700);
    }
  });

  it('answers where it was installed until the next installation takes changed settings over', async () => {
    await withEditedSettings(async ({ port }) => {
      await expect(engine.readStatus(target)).resolves.toMatchObject({ baseUrl: `http://127.0.0.1:${port}` });
      await expect(engine.control({ ...target, action: 'restart' })).resolves.toBeUndefined();

      await expect(engine.installOrUpdate({ ...target, selfHostRelayBinaryOverride: relayBinary() }))
        .resolves.toMatchObject({ relayUrl: 'http://127.0.0.1:43216' });
      await expect(engine.readStatus(target)).resolves.toMatchObject({ baseUrl: 'http://127.0.0.1:43216' });
    });
  });

  it('runs on as it was installed when the next installation takes changed settings over and fails', async () => {
    await withEditedSettings(async ({ port, settingsPath }) => {
      const before = await serviceFiles();
      computer.relayStarted = relayStarted;

      // Only the new version is reported: the one before answers again where it always did.
      await expect(update({ skipHealthCheck: false })).rejects.toThrow(/relay runtime did not become healthy \(http:\/\/127\.0\.0\.1:43216.*\)\. The previous version runs again\.$/);

      expect(await serviceFiles()).toEqual(before);
      await expect(engine.readStatus(target)).resolves.toMatchObject({ baseUrl: `http://127.0.0.1:${port}` });
      expect(await readFile(settingsPath, 'utf8')).toContain('PORT=43216');
    });
  });

  it('does not take whatever answers at the old address for the version before', async () => {
    await withEditedSettings(async () => {
      relayStarted(); // before the update
      await expect(update({ skipHealthCheck: false }))
        .rejects.toThrow(/relay runtime did not become healthy .*\. The previous version was put back, but nothing shows that it runs\.$/);
    });
  });

  it('refuses a package that cannot open the configured database and says that the relay runs on', async () => {
    await withEditedSettings(async ({ settingsPath }) => {
      computer.relayStarted = relayStarted;
      await mkdir(join(computer.homeDir, 'payload', 'prisma', 'sqlite', 'migrations'), { recursive: true });
      const settings = await readFile(settingsPath, 'utf8');
      await writeFile(settingsPath, settings.replace('PIGGERCODE_DB_PROVIDER=sqlite', 'PIGGERCODE_DB_PROVIDER=postgres'));

      await expect(update({ skipHealthCheck: false }))
        .rejects.toThrow(/supports only SQLite, but PIGGERCODE_DB_PROVIDER asks for postgres\. .*[^.]\. The previous version runs again\.$/);
    });
  });

  it('puts a service back that an older version installed with the settings in its unit', async () => {
    const olderUnit = '[Service]\nEnvironment=PORT=43215\n';
    await rm(join(servicesDir(), 'happier-server.env'));
    await writeFile(join(servicesDir(), 'happier-server.service'), olderUnit);
    computer.refusedRestarts = 1;

    await expect(update({ skipHealthCheck: true })).rejects.toThrow('Job failed');

    expect(await serviceFiles()).toEqual({ 'happier-server.service': olderUnit });
  });

  it('puts a service back whose folder the failed installation had moved', async () => {
    const { installRoot } = resolveRelayRuntimeDefaults({ platform: 'linux', mode: 'user', homeDir: computer.homeDir });
    const statePath = join(installRoot, 'self-host-state.json');
    await writeFile(statePath, (await readFile(statePath, 'utf8')).replace('"stable"', '"preview"'));
    const before = await serviceFiles();
    computer.refusedRestarts = 1;

    await expect(update({ skipHealthCheck: true, channel: 'preview' })).rejects.toThrow('Job failed');

    expect(existsSync(statePath)).toBe(true);
    expect(await serviceFiles()).toEqual(before);
  });

  it('leaves no service behind when the computer refuses the first one', async () => {
    await engine.control({ ...target, action: 'uninstall' });
    computer.hasUserSession = false;

    await expect(update({ skipHealthCheck: true })).rejects.toThrow('This user has no systemd session here');

    expect(await readdir(servicesDir())).toEqual([]);
  });

  it('removes the copy that belongs to the service together with the service', async () => {
    expect(existsSync(servicesDir())).toBe(true);

    await engine.control({ ...target, action: 'uninstall' });

    expect(await readdir(servicesDir())).toEqual([]);
  });
});
