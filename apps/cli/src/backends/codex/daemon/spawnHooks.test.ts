import { afterEach, describe, expect, it } from 'vitest';
import { dirname, join } from 'node:path';

import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createExecutableShim } from '@/testkit/fs/executableShim';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { codexDaemonSpawnHooks } from './spawnHooks';

const envKeys = ['PIGGERCODE_CODEX_ACP_BIN', 'PATH', 'CODEX_HOME'] as const;
const ORIGINAL_CWD = process.cwd();
const tempDirs = new Set<string>();
let envScope = createEnvKeyScope(envKeys);

async function createFakeBin(name: string): Promise<string> {
  const isWindows = process.platform === 'win32';
  const binPath = await createExecutableShim({
    dirPrefix: 'happier-codex-spawnhooks-',
    fileName: isWindows ? `${name}.cmd` : name,
    contents: isWindows ? ['@echo off', 'echo ok', ''].join('\r\n') : '#!/bin/sh\necho ok\n',
  });
  const dir = dirname(binPath);
  tempDirs.add(dir);
  return dir;
}

async function createNonExecutableBin(name: string): Promise<string> {
  const isWindows = process.platform === 'win32';
  const binPath = await createExecutableShim({
    dirPrefix: 'happier-codex-spawnhooks-nonexec-',
    fileName: isWindows ? `${name}.cmd` : name,
    contents: isWindows ? ['@echo off', 'echo ok', ''].join('\r\n') : '#!/bin/sh\necho ok\n',
    mode: isWindows ? undefined : 0o644,
  });
  const dir = dirname(binPath);
  tempDirs.add(dir);
  return dir;
}

afterEach(async () => {
  process.chdir(ORIGINAL_CWD);
  envScope.restore();
  envScope = createEnvKeyScope(envKeys);
  for (const dir of tempDirs) {
    await removeTempDir(dir);
  }
  tempDirs.clear();
});

describe('codexDaemonSpawnHooks.validateSpawn', () => {
  it('reports an absolute missing path for relative PIGGERCODE_CODEX_ACP_BIN', async () => {
    const cwd = await createTempDir('happier-codex-spawnhooks-cwd-');
    tempDirs.add(cwd);
    process.chdir(cwd);
    envScope.patch({ PIGGERCODE_CODEX_ACP_BIN: './missing-codex-acp' });

    const res = await codexDaemonSpawnHooks.validateSpawn!({ experimentalCodexAcp: true });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error('expected ACP spawn validation to fail');
    expect(res.errorMessage).toContain(join(cwd, 'missing-codex-acp'));
  });

  it('rejects ACP spawn when codex-acp is not installed on PATH', async () => {
    const pathDir = await createFakeBin('other-cli');
    envScope.patch({ PIGGERCODE_CODEX_ACP_BIN: undefined, PATH: pathDir });

    const res = await codexDaemonSpawnHooks.validateSpawn!({ experimentalCodexAcp: true });
    expect(res.ok).toBe(false);
  });

  it('rejects ACP spawn when codex-acp is not installed anywhere', async () => {
    const pathDir = await createTempDir('happier-codex-spawnhooks-empty-');
    tempDirs.add(pathDir);
    envScope.patch({ PIGGERCODE_CODEX_ACP_BIN: undefined, PATH: pathDir });

    const res = await codexDaemonSpawnHooks.validateSpawn!({ experimentalCodexAcp: true });
    expect(res.ok).toBe(false);
  });

  it('rejects ACP spawn when codex-acp on PATH is not executable on Unix', async () => {
    if (process.platform === 'win32') return;

    const pathDir = await createNonExecutableBin('codex-acp');
    envScope.patch({ PIGGERCODE_CODEX_ACP_BIN: undefined, PATH: pathDir });

    const res = await codexDaemonSpawnHooks.validateSpawn!({ experimentalCodexAcp: true });
    expect(res.ok).toBe(false);
  });
});

describe('codexDaemonSpawnHooks', () => {
  it('does not expose legacy generic token auth plumbing', async () => {
    expect('buildAuthEnv' in codexDaemonSpawnHooks).toBe(false);
  });
});

describe('codexDaemonSpawnHooks.validateSpawn (Codex CLI launch requirement)', () => {
  async function createIsolatedSpawnEnv(): Promise<NodeJS.ProcessEnv> {
    const home = await createTempDir('happier-codex-spawnhooks-home-');
    tempDirs.add(home);
    return { PATH: home, HOME: home, PIGGERCODE_HOME_DIR: home };
  }

  it('rejects a non-ACP spawn when no Codex CLI is resolvable', async () => {
    const environmentVariables = await createIsolatedSpawnEnv();

    const res = await codexDaemonSpawnHooks.validateSpawn!({ environmentVariables });

    expect(res.ok).toBe(false);
  });

  it('admits a non-ACP spawn when the Codex CLI is resolvable from the spawn environment', async () => {
    const environmentVariables = { ...await createIsolatedSpawnEnv(), PATH: await createFakeBin('codex') };

    const res = await codexDaemonSpawnHooks.validateSpawn!({ environmentVariables });

    expect(res).toEqual({ ok: true });
  });
});
