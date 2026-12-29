import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { configuration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { resolveClaudeConnectedServiceStableConfigDir } from '../connectedServices/resolveClaudeConnectedServiceStableAuthDir';
import { isFolderTrustedInClaude } from './claudeFolderTrust';

// Which folders an answer covers: `isFolderTrusted.test.ts`.
describe('isFolderTrustedInClaude', () => {
  const env = createEnvKeyScope(['HOME', 'CLAUDE_CONFIG_DIR', 'PIGGERCODE_CLAUDE_CONFIG_DIR']);
  let root = '';
  let project = '';

  beforeEach(async () => {
    root = await realpath(await createTempDir('claude-folder-trust-'));
    project = join(root, 'project');
    await mkdir(project);
    env.patch({ HOME: root, CLAUDE_CONFIG_DIR: undefined, PIGGERCODE_CLAUDE_CONFIG_DIR: undefined });
  });
  afterEach(async () => {
    env.restore();
    await removeTempDir(root);
  });

  async function answer(configDir: string, hasTrustDialogAccepted: unknown = true): Promise<void> {
    await mkdir(configDir, { recursive: true });
    await writeFile(join(configDir, '.claude.json'), JSON.stringify({ projects: { [project]: { hasTrustDialogAccepted } } }));
  }

  it('finds the answer the user gave in their own Claude, also in a config folder of their choice', async () => {
    await answer(join(root, 'own-config'));
    await expect(isFolderTrustedInClaude(project)).resolves.toBe(false);
    env.patch({ CLAUDE_CONFIG_DIR: join(root, 'own-config') });
    await expect(isFolderTrustedInClaude(project)).resolves.toBe(true);
  });

  it.each([
    { serviceId: 'claude-subscription', selection: { kind: 'profile', profileId: 'folder-trust' } },
    { serviceId: 'anthropic', selection: { kind: 'group', groupId: 'folder-trust' } },
  ] as const)('finds the answer the user gave in a session on an account ($selection.kind of $serviceId)', async ({ serviceId, selection }) => {
    const accountConfigDir = resolveClaudeConnectedServiceStableConfigDir({
      activeServerDir: configuration.activeServerDir,
      serviceId,
      fallbackProfileId: 'folder-trust',
      selection,
    })!;
    try {
      await answer(accountConfigDir);
      await expect(isFolderTrustedInClaude(project)).resolves.toBe(true);
    } finally {
      await removeTempDir(accountConfigDir);
    }
    await expect(isFolderTrustedInClaude(project)).resolves.toBe(false);
  });

  it('counts only a clear yes', async () => {
    for (const unclear of [false, 'true', 1, null]) {
      await answer(root, unclear);
      await expect(isFolderTrustedInClaude(project)).resolves.toBe(false);
    }
  });
});
