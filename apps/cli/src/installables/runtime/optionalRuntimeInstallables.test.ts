import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as tar from 'tar';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const boundary = vi.hoisted(() => ({
  home: '',
  publicKey: '',
  release: { assets: [] as Array<{ name: string; browser_download_url: string }> },
  requests: [] as string[],
  offline: false,
  releaseWait: null as Promise<void> | null,
}));

// Configuration, release HTTP transport and signing authority are external boundaries.
// Resolution, signature verification, extraction, promotion and capability logic stay real.
vi.mock('@/configuration', () => ({
  configuration: {
    get happyHomeDir() { return boundary.home; },
    get logsDir() { return join(boundary.home, 'logs'); },
    get settingsFile() { return join(boundary.home, 'settings.json'); },
    get activeServerDir() { return join(boundary.home, 'servers', 'fixture'); },
    currentCliVersion: '0.2.13-dev.6',
    publicReleaseRing: 'publicdev',
    isDaemonProcess: false,
  },
}));
vi.mock('@piggercode/release-runtime/http', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    requestJson: async ({ url }: { url: string }) => {
      boundary.requests.push(url);
      await boundary.releaseWait;
      if (boundary.offline) throw new Error('offline fixture');
      return boundary.release;
    },
  };
});
vi.mock('@piggercode/release-runtime/minisign', async (importOriginal) => ({
  ...await importOriginal<typeof import('@piggercode/release-runtime/minisign')>(),
  get DEFAULT_MINISIGN_PUBLIC_KEY() { return boundary.publicKey; },
}));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    existsSync: (path: Parameters<typeof actual.existsSync>[0]) => {
      const normalized = String(path).replaceAll('\\', '/');
      if (normalized.includes('/tools/unpacked/difft')) return false;
      return actual.existsSync(path);
    },
  };
});

import { installableDepCapabilities } from '@/capabilities/registry/installableDeps';
import { registerDifftasticHandler } from '@/rpc/handlers/difftastic';
import { setActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { accountSettingsParse, INSTALLABLE_KEYS } from '@piggercode/protocol';
import { ensureOptionalRuntime } from './optionalRuntimeInstallables';

function publishAccountSettings(
  settings = accountSettingsParse({}),
  source: 'network' | 'cache' | 'none' = 'cache',
) {
  setActiveAccountSettingsSnapshot({
    source,
    loadedAtMs: Date.now(),
    settingsVersion: 1,
    settingsSecretsReadKeys: [],
    settings,
  });
}

function difftasticCapability() {
  const capability = installableDepCapabilities.find((candidate) => candidate.descriptor.id === 'dep.difftastic');
  expect(capability, 'Difftastic must expose explicit installation for offline preparation').toBeDefined();
  return capability!;
}

async function prepareSignedDifftasticRelease() {
  const kind = 'difftastic';
  const root = join(boundary.home, 'fixture', kind);
  const entry = join(root, process.platform === 'win32' ? 'difft.exe' : 'difft');
  await mkdir(root, { recursive: true });
  await writeFile(entry, '#!/bin/sh\nprintf "Difftastic acquired fixture\\n"\n');
  await chmod(entry, 0o755);
  const chunks: Buffer[] = [];
  for await (const chunk of tar.c({ cwd: dirname(root), gzip: true }, [kind])) chunks.push(Buffer.from(chunk));
  const bytes = Buffer.concat(chunks);
  const os = process.platform === 'win32' ? 'windows' : process.platform;
  const product = 'happier-difftastic';
  const version = '0.2.13-dev.6';
  const archiveName = `${product}-v${version}-${os}-${process.arch}.tar.gz`;
  const checksumName = `checksums-${product}-v${version}.txt`;
  const checksums = `${createHash('sha256').update(bytes).digest('hex')}  ${archiveName}\n`;
  const keys = generateKeyPairSync('ed25519');
  const keyId = Buffer.from('0123456789abcdef', 'hex');
  const publicBytes = Buffer.from(keys.publicKey.export({ format: 'jwk' }).x!, 'base64url');
  boundary.publicKey = `untrusted comment: test key\n${Buffer.concat([Buffer.from('Ed'), keyId, publicBytes]).toString('base64')}\n`;
  const signature = sign(null, Buffer.from(checksums), keys.privateKey);
  const suffix = Buffer.from('test');
  const signedFile = [
    'untrusted comment: test signature',
    Buffer.concat([Buffer.from('Ed'), keyId, signature]).toString('base64'),
    'trusted comment: test',
    sign(null, Buffer.concat([signature, suffix]), keys.privateKey).toString('base64'),
  ].join('\n');
  const asset = (name: string, content: Buffer | string) => ({
    name,
    browser_download_url: `data:application/octet-stream;base64,${Buffer.from(content).toString('base64')}`,
  });
  boundary.release = { assets: [asset(archiveName, bytes), asset(checksumName, checksums), asset(`${checksumName}.minisig`, signedFile)] };
}

beforeEach(async () => {
  boundary.home = await mkdtemp(join(tmpdir(), 'happier-optional-runtime-'));
  boundary.requests = [];
  boundary.offline = false;
  boundary.releaseWait = null;
  vi.stubEnv('PIGGERCODE_HOME_DIR', boundary.home);
  await prepareSignedDifftasticRelease();
  await writeFile(join(boundary.home, 'settings.json'), JSON.stringify({ schemaVersion: 1, machineId: 'fixture-machine' }));
});

afterEach(async () => {
  await rm(boundary.home, { recursive: true, force: true });
  vi.unstubAllEnvs();
  resetActiveAccountSettingsSnapshotForTests();
});

describe('optional runtime installation through capabilities', () => {
  it('exposes pending acquisition and shares simultaneous explicit installs', async () => {
    let resume = () => {};
    boundary.releaseWait = new Promise<void>((resolve) => { resume = resolve; });
    const capability = difftasticCapability();
    const first = capability.invoke!({ method: 'install' });
    const second = capability.invoke!({ method: 'install' });
    try {
      expect(await capability.detect({ request: { id: 'dep.difftastic' }, context: { cliSnapshot: null } })).toMatchObject({ installed: false, runtimeState: 'downloading' });
    } finally {
      resume();
    }
    expect(await first).toMatchObject({ ok: true });
    expect(await second).toMatchObject({ ok: true });
    expect(boundary.requests).toHaveLength(1);
  });
  it('does not acquire during detection, explicitly installs verified bytes, and detects them offline', async () => {
    const capability = difftasticCapability();
    const detect = () => capability.detect({ request: { id: 'dep.difftastic' }, context: { cliSnapshot: null } });
    expect(await detect()).toMatchObject({ installed: false });
    expect(boundary.requests).toEqual([]);
    const installed = await capability.invoke!({ method: 'install' });
    expect(installed).toMatchObject({ ok: true });
    expect(boundary.requests).toEqual([expect.stringContaining('/releases/tags/cli-v0.2.13-dev.6')]);
    boundary.offline = true;
    const status = await detect();
    expect(status).toMatchObject({ installed: true, installedVersion: '0.2.13-dev.6' });
    expect(boundary.requests).toHaveLength(1);
    expect(status).toHaveProperty('binPath');
    const entry = (status as { binPath: string }).binPath;
    expect(await readFile(entry, 'utf8')).toContain('Difftastic acquired fixture');
  });

  it('reports acquisition failure and allows explicit retry without publishing an incomplete runtime', async () => {
    const capability = difftasticCapability();
    boundary.offline = true;
    expect(await capability.invoke!({ method: 'install' })).toMatchObject({ ok: false, error: { code: 'install-failed' } });
    expect(await capability.detect({ request: { id: 'dep.difftastic' }, context: { cliSnapshot: null } })).toMatchObject({ installed: false });
    boundary.offline = false;
    expect(await capability.invoke!({ method: 'install' })).toMatchObject({ ok: true });
  });

  it('defers automatic acquisition until policy is available while preserving explicit install and offline reuse', async () => {
    const load = () => ensureOptionalRuntime(INSTALLABLE_KEYS.DIFFTASTIC);

    await expect(load()).rejects.toThrow(/deferred until account settings are available/);
    expect(boundary.requests).toEqual([]);

    publishAccountSettings(accountSettingsParse({}), 'none');
    await expect(load()).rejects.toThrow(/deferred until account settings are available/);
    expect(boundary.requests).toEqual([]);

    expect(await difftasticCapability().invoke!({ method: 'install' })).toMatchObject({ ok: true });
    expect(boundary.requests).toHaveLength(1);

    boundary.offline = true;
    expect(await readFile(await load(), 'utf8')).toContain('Difftastic acquired fixture');
    expect(boundary.requests).toHaveLength(1);
  });

  it('honors the existing machine auto-install opt-out on first use', async () => {
    publishAccountSettings(accountSettingsParse({ installablesPolicyByMachineId: { 'fixture-machine': { difftastic: { autoInstallWhenNeeded: false } } } }));
    await expect(ensureOptionalRuntime(INSTALLABLE_KEYS.DIFFTASTIC)).rejects.toThrow(/install.*machine settings/i);
    expect(boundary.requests).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('acquires difftastic through its existing RPC and keeps the response usable offline', async () => {
    publishAccountSettings();
    let invoke: (request: unknown) => unknown = () => { throw new Error('handler missing'); };
    registerDifftasticHandler({ registerHandler: (_name, handler) => { invoke = handler as typeof invoke; } }, boundary.home);
    expect(await invoke({ args: ['--version'] })).toMatchObject({ success: true, exitCode: 0, stdout: 'Difftastic acquired fixture\n' });
    expect(boundary.requests).toHaveLength(1);
    boundary.offline = true;
    expect(await invoke({ args: ['--version'] })).toMatchObject({ success: true, stdout: 'Difftastic acquired fixture\n' });
    expect(boundary.requests).toHaveLength(1);
  });
});
