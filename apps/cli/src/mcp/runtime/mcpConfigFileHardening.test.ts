import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { projectPath } from '@/projectPath';
import { resolveCliTsxTsconfigPath, resolveTsxImportHookPath } from '@/utils/spawnHappyCLI';

import { writeSecureMcpRuntimeConfigFile } from './writeSecureMcpRuntimeConfigFile';

function resolveEnvRecord(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') out[key] = value;
  }
  return out;
}

function resolveRemoteBridgeInvocation(): { command: string; args: string[]; env?: Record<string, string> } {
  const sourceEntrypoint = join(projectPath(), 'src', 'mcp', 'bridges', 'remoteMcpStdioBridge.ts');
  const tsxHook = resolveTsxImportHookPath();
  if (existsSync(sourceEntrypoint) && tsxHook) {
    return {
      command: process.execPath,
      args: ['--no-warnings', '--no-deprecation', '--import', tsxHook, sourceEntrypoint],
      env: { TSX_TSCONFIG_PATH: resolveCliTsxTsconfigPath() },
    };
  }

  const distEntrypoint = join(projectPath(), 'dist', 'mcp', 'bridges', 'remoteMcpStdioBridge.mjs');
  if (existsSync(distEntrypoint)) return { command: process.execPath, args: [distEntrypoint] };
  throw new Error('Expected a source or built remote bridge entrypoint');
}

describe('MCP runtime config hardening', () => {
  it('writes config files with a UUID name under a 0700 tmp directory', async () => {
    const prefix = `happier-mcp-runtime-config-writer-test-${Date.now()}`;

    const configPath = await writeSecureMcpRuntimeConfigFile({
      prefix,
      tmpDir: null,
      payload: { hello: 'world' },
    });

    const dir = dirname(configPath);
    try {
      expect(dir).not.toBe(join(tmpdir(), prefix));
      expect(join(dir, basename(configPath))).toBe(configPath);

      const name = basename(configPath);
      expect(name).toMatch(new RegExp(`^${prefix}\\.owned\\.[0-9a-fA-F-]{36}\\.json$`));

      if (process.platform !== 'win32') {
        const fileMode = (await stat(configPath)).mode & 0o777;
        expect(fileMode).toBe(0o600);

        const dirMode = (await stat(dir)).mode & 0o777;
        expect(dirMode).toBe(0o700);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('leaves remote bridge config files under the materializer control', async () => {
    const bridgeInvocation = resolveRemoteBridgeInvocation();

    const tmp = await mkdtemp(join(tmpdir(), 'happier-mcp-remote-bridge-test-'));
    const configPath = join(tmp, 'happier-mcp-remote-bridge.json');
    await writeFile(configPath, '{"headers":{"Authorization":"SECRET"}', { mode: 0o600 });

    const child = spawn(bridgeInvocation.command, bridgeInvocation.args, {
      env: {
        ...resolveEnvRecord(),
        ...(bridgeInvocation.env ?? {}),
        PIGGERCODE_MCP_REMOTE_BRIDGE_CONFIG_FILE: configPath,
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });

    const exitCode = await new Promise<number>((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code) => resolve(code ?? -1));
    });

    expect(exitCode).not.toBe(0);
    expect(existsSync(configPath)).toBe(true);
    await rm(tmp, { recursive: true, force: true });
  });
});
