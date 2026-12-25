import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { claudePreflightModelsProbeAdapter } from './claudePreflightModelsProbeAdapter';
import { claudeCatalogProcessFixture, waitForClosed } from './claudeCatalogProcessFixture.testkit';

const sdkLogEnv = createEnvKeyScope(['DEBUG', 'DEBUG_SDK']);
beforeEach(() => sdkLogEnv.patch({ DEBUG: undefined, DEBUG_SDK: undefined }));
afterEach(() => sdkLogEnv.restore());

describe('Claude pre-session native catalogs', () => {
  it('settles cancellation only after the owned native process closes', async () => {
    await withTempDir('happier-claude-catalog-cancel-', async (cwd) => {
      const executable = join(cwd, 'claude.js');
      const logPath = join(cwd, 'transport.jsonl');
      await writeFile(executable, claudeCatalogProcessFixture);
      const controller = new AbortController();
      const pending = claudePreflightModelsProbeAdapter.probeCatalogsRaw!({ cwd, timeoutMs: 5_000, signal: controller.signal,
        processEnv: { ...process.env, PIGGERCODE_CLAUDE_PATH: executable,
          PIGGERCODE_E2E_FAKE_CLAUDE_LOG: logPath, PIGGERCODE_E2E_CATALOG_HANG: '1' } });
      const rejected = expect(pending).rejects.toThrow(/abort|cancel/i);
      let pid = 0;
      try {
        await vi.waitFor(async () => {
          const events = (await readFile(logPath, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as { type: string; pid?: number });
          pid = events.find((event) => event.type === 'spawn')?.pid ?? 0;
          expect(pid).toBeGreaterThan(0);
          expect(events.some((event) => event.type === 'control_request')).toBe(true);
        });
        controller.abort();
        await rejected;
        expect(() => process.kill(pid, 0)).toThrow();
      } finally {
        controller.abort();
        await pending.catch(() => undefined);
        await waitForClosed(logPath);
      }
    });
  });

  it('returns native slash commands without a prompt or persistent session and closes the subprocess', async () => {
    await withTempDir('happier-claude-catalog-', async (cwd) => {
      const executable = join(cwd, 'claude.js');
      const logPath = join(cwd, 'transport.jsonl');
      await writeFile(executable, claudeCatalogProcessFixture);
      const result = await claudePreflightModelsProbeAdapter.probeCatalogsRaw?.({
        cwd,
        timeoutMs: 5_000,
        accountSettings: { claudeRemoteSettingSourcesV2: ['project'] },
        processEnv: {
          ...process.env,
          PIGGERCODE_CLAUDE_PATH: executable,
          CLAUDE_CONFIG_DIR: join(cwd, 'selected-config'),
          CLAUDECODE: 'parent-session',
          CLAUDE_CODE_OAUTH_REFRESH_TOKEN: 'must-not-forward',
          PIGGERCODE_E2E_FAKE_CLAUDE_LOG: logPath,
          PIGGERCODE_E2E_CATALOG_COMMANDS: JSON.stringify([{ name: 'review', description: 'Review changes', argumentHint: '' }]),
        },
      });
      expect(result).toEqual({ commands: [{ name: 'review', description: 'Review changes', argumentHint: '' }], skills: null });
      const events = await waitForClosed(logPath);
      expect(events[0]).toMatchObject({ type: 'spawn', cwd, configDir: join(cwd, 'selected-config') });
      expect(events[0]?.nestedSession).toBeUndefined();
      expect(events[0]?.refreshToken).toBeUndefined();
      expect(events[0]?.argv).toEqual(expect.arrayContaining(['--no-session-persistence', '--setting-sources=project']));
      expect(events.some((event) => event.type === 'control_request')).toBe(true);
      expect(events.some((event) => event.type === 'user')).toBe(false);
      expect(events.some((event) => event.type === 'closed')).toBe(true);
    });
  });

  it('distinguishes an observed empty command catalog from unsupported skill mentions', async () => {
    await withTempDir('happier-claude-catalog-empty-', async (cwd) => {
      const executable = join(cwd, 'claude.js');
      const logPath = join(cwd, 'transport.jsonl');
      await writeFile(executable, claudeCatalogProcessFixture);
      const result = await claudePreflightModelsProbeAdapter.probeCatalogsRaw?.({ cwd, timeoutMs: 5_000, processEnv: {
        ...process.env, PIGGERCODE_CLAUDE_PATH: executable,
        PIGGERCODE_E2E_FAKE_CLAUDE_LOG: logPath, PIGGERCODE_E2E_CATALOG_COMMANDS: '[]',
      } });
      expect(result).toEqual({ commands: [], skills: null });
      expect((await waitForClosed(logPath)).some((event) => event.type === 'closed')).toBe(true);
    });
  });

  it('rejects at the owning probe deadline and closes a pending initialization', async () => {
    await withTempDir('happier-claude-catalog-timeout-', async (cwd) => {
      const executable = join(cwd, 'claude.js');
      const logPath = join(cwd, 'transport.jsonl');
      await writeFile(executable, claudeCatalogProcessFixture);
      const pending = claudePreflightModelsProbeAdapter.probeCatalogsRaw?.({ cwd, timeoutMs: 500, processEnv: {
        ...process.env, PIGGERCODE_CLAUDE_PATH: executable,
        PIGGERCODE_E2E_FAKE_CLAUDE_LOG: logPath, PIGGERCODE_E2E_CATALOG_HANG: '1',
      } });
      await expect(pending).rejects.toThrow(/timed out/i);
      expect((await waitForClosed(logPath)).some((event) => event.type === 'closed')).toBe(true);
    });
  });
});
