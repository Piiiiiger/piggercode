import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { writeHappierCliChoice } from '@piggercode/cli-common/firstPartyRuntime';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { planDaemonServiceInstall, type DaemonServicePlatform } from './plan';
import {
  resolveDaemonServiceInstallRuntimeTarget,
  resolveDaemonServiceRefreshRuntimeTarget,
  resolveManagedDaemonServiceShimPath,
} from './resolveDaemonServiceInstallRuntimeTarget';

const tempDirs: string[] = [];

async function createHappierHomeWithManagedShim(): Promise<Readonly<{ processEnv: NodeJS.ProcessEnv; shimPath: string }>> {
  const happierHomeDir = await mkdtemp(join(tmpdir(), 'happier-service-runtime-choice-'));
  tempDirs.push(happierHomeDir);
  const shimPath = join(happierHomeDir, 'bin', process.platform === 'win32' ? 'piggercode.exe' : 'piggercode');
  await mkdir(join(happierHomeDir, 'bin'), { recursive: true });
  await writeFile(shimPath, '#!/bin/sh\n', 'utf8');
  return { processEnv: { PIGGERCODE_HOME_DIR: happierHomeDir }, shimPath };
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(tempDirs.splice(0).map(async (dir) => rm(dir, { recursive: true, force: true })));
});

describe('the managed shim a background service runs (R12)', () => {
  it('is the installed managed shim while this computer has not chosen its own CLI', async () => {
    const { processEnv, shimPath } = await createHappierHomeWithManagedShim();

    expect(await resolveManagedDaemonServiceShimPath({ targetMode: 'default-following', processEnv })).toBe(shimPath);

    await writeHappierCliChoice({ choice: { mode: 'managed' }, processEnv });
    expect(await resolveManagedDaemonServiceShimPath({ targetMode: 'default-following', processEnv })).toBe(shimPath);
  });

  it('is none once this computer chose "Keep my own", so the service runs the CLI that installs it', async () => {
    const { processEnv } = await createHappierHomeWithManagedShim();
    await writeHappierCliChoice({ choice: { mode: 'own', command: '/usr/local/bin/happier' }, processEnv });

    expect(await resolveManagedDaemonServiceShimPath({ targetMode: 'default-following', processEnv })).toBeNull();
    expect(await resolveManagedDaemonServiceShimPath({ targetMode: 'pinned', channel: 'stable', processEnv })).toBeNull();
  });
});

describe('the program a refreshed service definition launches', () => {
  /** The managed layout after an update from 1.0.0 to 1.1.0: both versions on disk, the shim, PiggerCode's own Node. */
  async function createUpdatedManagedInstall(options: Readonly<{ ownNode?: boolean }> = {}) {
    for (const name of ['PIGGERCODE_JS_RUNTIME_PATH', 'PIGGERCODE_MANAGED_NODE_BIN', 'PIGGERCODE_NODE_PATH']) vi.stubEnv(name, undefined);
    const { processEnv, shimPath } = await createHappierHomeWithManagedShim();
    const happierHomeDir = String(processEnv.PIGGERCODE_HOME_DIR);
    const script = (version: string) => join(happierHomeDir, 'cli', 'versions', version, 'package-dist', 'index.mjs');
    for (const version of ['1.0.0', '1.1.0']) {
      await mkdir(join(script(version), '..'), { recursive: true });
      await writeFile(script(version), '', 'utf8');
    }
    await writeFile(join(happierHomeDir, 'cli', 'current.version'), '1.1.0\n', 'utf8');
    const windows = process.platform === 'win32';
    const ownNode = join(happierHomeDir, 'tools', 'js-runtime', 'current', 'bin', windows ? 'happier-js-runtime.cmd' : 'happier-js-runtime');
    if (options.ownNode ?? true) {
      const nodeBinary = join(happierHomeDir, 'tools', 'js-runtime', 'current', 'runtime', ...(windows ? ['node.exe'] : ['bin', 'node']));
      for (const file of [ownNode, nodeBinary]) {
        await mkdir(join(file, '..'), { recursive: true });
        await writeFile(file, '#!/bin/sh\n', { encoding: 'utf8', mode: 0o755 });
      }
    }
    return { processEnv, happierHomeDir, shimPath, script, ownNode };
  }

  function definitionLaunching(platform: DaemonServicePlatform, happierHomeDir: string, nodePath: string, entryPath: string): string {
    return planDaemonServiceInstall({
      platform, mode: 'user', channel: 'stable', targetMode: 'default-following', instanceId: 'cloud', uid: 1000,
      userHomeDir: join(happierHomeDir, '..'), happierHomeDir,
      serverUrl: 'https://relay.example.test', webappUrl: 'https://relay.example.test', publicServerUrl: 'https://relay.example.test',
      nodePath, entryPath,
    }).files[0]!.content;
  }

  const target = { targetMode: 'default-following', channel: 'stable' } as const;

  it.each(['linux', 'darwin'] as const)('is still the shim for a service that runs it (%s)', async (platform) => {
    const { processEnv, happierHomeDir, shimPath, script, ownNode } = await createUpdatedManagedInstall();

    expect(await resolveDaemonServiceRefreshRuntimeTarget({
      ...target, platform, processEnv,
      installedContents: definitionLaunching(platform, happierHomeDir, shimPath, ''),
      runtime: { nodePath: ownNode, entryPath: script('1.1.0'), happierHomeDir },
    })).toEqual({ nodePath: shimPath, entryPath: '' });
  });

  it.each([
    { asks: 'the version the update replaced', nodePath: 'own', entry: '1.0.0' },
    { asks: 'the CLI under another Node', nodePath: '/usr/bin/node', entry: '1.1.0' },
  ])('is the current version\'s script for a service that runs the managed script, when $asks asks', async ({ nodePath, entry }) => {
    const { processEnv, happierHomeDir, script, ownNode } = await createUpdatedManagedInstall();
    const runtime = { nodePath: nodePath === 'own' ? ownNode : nodePath, entryPath: script(entry), happierHomeDir };

    for (const installedVersion of ['1.0.0', '1.1.0']) {
      expect(await resolveDaemonServiceRefreshRuntimeTarget({
        ...target, platform: 'linux', processEnv, runtime,
        installedContents: definitionLaunching('linux', happierHomeDir, ownNode, script(installedVersion)),
      })).toEqual({ nodePath: ownNode, entryPath: script('1.1.0') });
    }
  });

  it('is the shim for a service that ran the managed script with a Node of PiggerCode that is gone', async () => {
    const { processEnv, happierHomeDir, shimPath, script, ownNode } = await createUpdatedManagedInstall({ ownNode: false });

    expect(await resolveDaemonServiceRefreshRuntimeTarget({
      ...target, platform: 'linux', processEnv,
      installedContents: definitionLaunching('linux', happierHomeDir, ownNode, script('1.0.0')),
      runtime: { nodePath: join(happierHomeDir, 'cli', 'versions', '1.1.0', 'piggercode'), entryPath: '', happierHomeDir },
    })).toEqual({ nodePath: shimPath, entryPath: '' });
  });

  it.each(['a CLI of the user\'s own', 'the managed script, after this computer chose its own CLI'])('is the script of the CLI that asks for a service that runs %s', async (runs) => {
    const { processEnv, happierHomeDir, script, ownNode } = await createUpdatedManagedInstall();
    const ownCli = { nodePath: '/usr/bin/node', entryPath: '/usr/lib/node_modules/@piggercode/cli/package-dist/index.mjs' };
    if (runs.startsWith('the managed')) {
      await writeHappierCliChoice({ choice: { mode: 'own', command: '/usr/bin/piggercode' }, processEnv });
    }

    expect(await resolveDaemonServiceRefreshRuntimeTarget({
      ...target, platform: 'linux', processEnv,
      installedContents: runs.startsWith('the managed')
        ? definitionLaunching('linux', happierHomeDir, ownNode, script('1.0.0'))
        : definitionLaunching('linux', happierHomeDir, ownCli.nodePath, '/usr/lib/node_modules/@piggercode/cli/dist/index.mjs'),
      runtime: { ...ownCli, happierHomeDir },
    })).toEqual(ownCli);
  });
});

/** A Homebrew prefix with one `happier` keg, linked the way `brew install` links it. */
async function createHomebrewKeg(prefix: string, version: string): Promise<string> {
  const kegExecutable = join(prefix, 'Cellar', 'happier', version, 'libexec', 'happier');
  await mkdir(join(kegExecutable, '..'), { recursive: true });
  await writeFile(kegExecutable, '#!/bin/sh\n', 'utf8');
  await chmod(kegExecutable, 0o755);
  await mkdir(join(prefix, 'opt'), { recursive: true });
  await rm(join(prefix, 'opt', 'happier'), { force: true });
  await symlink(join('..', 'Cellar', 'happier', version), join(prefix, 'opt', 'happier'));
  return kegExecutable;
}

describe('the runtime a background service records for a Homebrew CLI', () => {
  it.skipIf(process.platform === 'win32')('is the keg-independent opt path, which still resolves after brew upgrade', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-service-runtime-brew-'));
    tempDirs.push(root);
    const prefix = join(root, 'homebrew');
    const happierHomeDir = join(root, 'home');
    await mkdir(happierHomeDir, { recursive: true });
    // A JS runtime is available, so the only question is which launcher the service records.
    const processEnv = { PIGGERCODE_HOME_DIR: happierHomeDir, PIGGERCODE_JS_RUNTIME_PATH: process.execPath };
    const stableLauncher = join(prefix, 'opt', 'happier', 'libexec', 'happier');

    // Bun reports `execPath` as the resolved file inside the versioned keg.
    const kegExecutable = await createHomebrewKeg(prefix, '0.2.12');
    expect(await resolveDaemonServiceInstallRuntimeTarget({ currentExecPath: kegExecutable, processEnv }))
      .toEqual({ nodePath: stableLauncher, entryPath: '' });

    // `brew upgrade` installs the next keg, repoints opt and cleans the old keg up; the recorded
    // launcher is still what the expected definition (the drift check) resolves to.
    await createHomebrewKeg(prefix, '0.2.13');
    await rm(join(prefix, 'Cellar', 'happier', '0.2.12'), { recursive: true, force: true });
    expect(await resolveDaemonServiceInstallRuntimeTarget({ allowBootstrap: false, currentExecPath: stableLauncher, processEnv }))
      .toEqual({ nodePath: stableLauncher, entryPath: '' });

    // The drift check builds the expected definition from the CLI runtime's JS runtime path (a
    // managed node, when one is installed); the running Homebrew CLI still decides the launcher.
    const originalExecPath = process.execPath;
    Object.defineProperty(process, 'execPath', {
      value: join(prefix, 'Cellar', 'happier', '0.2.13', 'libexec', 'happier'),
      configurable: true,
      writable: true,
    });
    try {
      expect(await resolveDaemonServiceInstallRuntimeTarget({ allowBootstrap: false, currentExecPath: originalExecPath, processEnv }))
        .toEqual({ nodePath: stableLauncher, entryPath: '' });
    } finally {
      Object.defineProperty(process, 'execPath', { value: originalExecPath, configurable: true, writable: true });
    }
  });

  it.skipIf(process.platform === 'win32')('leaves an npm CLI running on a Homebrew Node to its JS runtime, never opt/node', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-service-runtime-brew-node-'));
    tempDirs.push(root);
    const prefix = join(root, 'homebrew');
    const nodeKeg = join(prefix, 'Cellar', 'node', '22.9.0', 'bin', 'node');
    await mkdir(join(nodeKeg, '..'), { recursive: true });
    await writeFile(nodeKeg, '#!/bin/sh\n', 'utf8');
    await chmod(nodeKeg, 0o755);
    await mkdir(join(prefix, 'opt'), { recursive: true });
    await symlink(join('..', 'Cellar', 'node', '22.9.0'), join(prefix, 'opt', 'node'));
    const happierHomeDir = join(root, 'home');
    await mkdir(happierHomeDir, { recursive: true });
    const jsRuntime = process.execPath;
    const processEnv = { PIGGERCODE_HOME_DIR: happierHomeDir, PIGGERCODE_JS_RUNTIME_PATH: jsRuntime };

    const originalExecPath = process.execPath;
    Object.defineProperty(process, 'execPath', { value: nodeKeg, configurable: true, writable: true });
    try {
      const target = await resolveDaemonServiceInstallRuntimeTarget({ currentExecPath: nodeKeg, processEnv });
      expect(target.nodePath).toBe(jsRuntime);
      expect(target.nodePath).not.toBe(join(prefix, 'opt', 'node', 'bin', 'node'));
    } finally {
      Object.defineProperty(process, 'execPath', { value: originalExecPath, configurable: true, writable: true });
    }
  });
});
