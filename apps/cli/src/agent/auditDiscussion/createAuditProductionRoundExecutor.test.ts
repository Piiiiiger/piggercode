import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1 } from '@piggercode/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { agyCredentialDir, agyTokenPath } from '@/backends/agy/accounts/agyAccountNamespace';
import { createProbeTempDir, writeExecutableScript } from '@/capabilities/probes/agentModelsProbe.testkit';
import { hasUserNamespaces, skipWithout } from '@/testkit/machineNeeds';

const cannotRunHere = process.platform !== 'linux' || skipWithout({ 'user namespaces': hasUserNamespaces() });

describe('review rounds on this machine', () => {
  let fixture: Awaited<ReturnType<typeof createProbeTempDir>>;

  beforeEach(async () => {
    fixture = await createProbeTempDir('piggercode-audit-agy');
    const { dir } = fixture;
    await mkdir(join(dir, 'home'));
    for (const login of ['b', 'c']) {
      const loginHome = join(dir, 'piggercode', 'agy-accounts', login);
      await mkdir(agyCredentialDir(loginHome), { recursive: true });
      await mkdir(join(loginHome, '.gemini', 'antigravity-cli'), { recursive: true });
      await writeFile(agyTokenPath(loginHome), login);
    }
    await writeFile(join(dir, 'piggercode', 'agy-accounts', '.home-adopted'), '');
    // agy (the boundary): the plan of `b` has Claude models only, that of `c` a Gemini one; a prompt is noted and fails.
    await writeExecutableScript(join(dir, 'agy'), `#!/bin/sh
login=$(cat "$HOME/.gemini/antigravity-cli/antigravity-oauth-token")
if [ "$1" = models ]; then
  [ "$login" = b ] && printf 'claude-opus-5-5-medium\\tClaude Opus 5.5 (Medium)\\n'
  [ "$login" = c ] && printf 'gemini-4-neon-medium\\tGemini 4 Neon (Medium)\\n'
  exit 0
fi
echo "$login" >> '${join(dir, 'prompted')}'
exit 1
`);
    vi.stubEnv('PIGGERCODE_AGY_PATH', join(dir, 'agy'));
    vi.stubEnv('PIGGERCODE_HOME_DIR', join(dir, 'piggercode'));
    vi.stubEnv('HOME', join(dir, 'home'));
    vi.resetModules();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fixture.cleanup();
  });

  it.skipIf(cannotRunHere)('runs agy only on a login that itself offers a model of another vendor', async () => {
    const { createAuditProductionRoundExecutor } = await import('./createAuditProductionRoundExecutor');
    const executeRound = createAuditProductionRoundExecutor({
      cwd: fixture.dir,
      credentials: null,
      primaryAgentId: 'claude',
      getAccountSettings: () => ({
        auditDiscussionSettingsV1: {
          ...DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1,
          slotsByTier: {
            ...DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1.slotsByTier,
            standard: { slot1: { targetMode: 'provider', agentId: 'agy', modelMode: 'auto' } },
          },
        },
      }),
      getPrimaryModelInfo: () => ({ modelId: 'claude-opus-5-5', reasoningEffort: null }),
    });
    await executeRound({
      sessionId: 'session-1',
      discussionId: 'discussion-1',
      primaryAgentId: 'claude',
      tier: 'standard',
      round: 1,
      buildPrompt: () => 'review this',
      signal: new AbortController().signal,
    });
    expect(new Set((await readFile(join(fixture.dir, 'prompted'), 'utf8')).trim().split('\n'))).toEqual(new Set(['c']));
  });
});
