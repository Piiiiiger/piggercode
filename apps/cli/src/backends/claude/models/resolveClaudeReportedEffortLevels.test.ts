import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createEnvKeyScope } from '@/testkit/env/envScope';

import type { AnthropicModelEntry } from './fetchAnthropicModels';

const { fetchAnthropicModelsMock, readClaudeCodeNativeCredentialMock } = vi.hoisted(() => ({
  fetchAnthropicModelsMock: vi.fn<(...args: unknown[]) => Promise<AnthropicModelEntry[] | null>>(),
  readClaudeCodeNativeCredentialMock: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
}));

vi.mock('./fetchAnthropicModels', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./fetchAnthropicModels')>();
  return { ...actual, fetchAnthropicModels: fetchAnthropicModelsMock };
});

vi.mock('@/backends/claude/connectedServices/nativeAuth/claudeCodeCredentialFile', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/backends/claude/connectedServices/nativeAuth/claudeCodeCredentialFile')>();
  return { ...actual, readClaudeCodeNativeCredential: readClaudeCodeNativeCredentialMock };
});

import { resetClaudeModelCatalogCacheForTests } from './resolveClaudeModelCatalog';
import { resolveClaudeReportedEffortLevels } from './resolveClaudeReportedEffortLevels';

const envKeys = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_OAUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
] as const;
let envScope = createEnvKeyScope(envKeys);

const effortCapabilities = (tiers: readonly string[]): AnthropicModelEntry['capabilities'] => ({
  effort: {
    supported: true,
    ...Object.fromEntries(tiers.map((tier) => [tier, { supported: true }])),
  },
});

const reportedLevels = (modelId: string, accountSettings?: Readonly<Record<string, unknown>> | null) =>
  resolveClaudeReportedEffortLevels({ modelId, timeoutMs: 1_000, accountSettings });

beforeEach(() => {
  fetchAnthropicModelsMock.mockReset();
  readClaudeCodeNativeCredentialMock.mockReset();
  readClaudeCodeNativeCredentialMock.mockResolvedValue(null);
  resetClaudeModelCatalogCacheForTests();
  envScope.restore();
  envScope = createEnvKeyScope(envKeys);
  process.env.ANTHROPIC_API_KEY = 'sk-ant-key';
});

afterEach(() => {
  // Leave no cached catalog behind: the cache is module state, so a later suite sharing this
  // module context would otherwise read entries this one populated.
  resetClaudeModelCatalogCacheForTests();
  envScope.restore();
  envScope = createEnvKeyScope(envKeys);
});

describe('resolveClaudeReportedEffortLevels', () => {
  it('reports the tiers a discovered model declares', async () => {
    fetchAnthropicModelsMock.mockResolvedValue([
      { id: 'claude-opus-9', displayName: 'Opus 9', capabilities: effortCapabilities(['low', 'high', 'xhigh']) },
    ]);

    await expect(reportedLevels('claude-opus-9')).resolves.toEqual(['low', 'high', 'xhigh']);
  });

  it('does not look tiers up when the account turned model lookups off', async () => {
    fetchAnthropicModelsMock.mockResolvedValue([
      { id: 'claude-opus-9', displayName: 'Opus 9', capabilities: effortCapabilities(['low', 'high']) },
    ]);

    await expect(reportedLevels('claude-opus-9', { claudeDynamicModelProbeEnabled: false })).resolves.toEqual([]);
    expect(readClaudeCodeNativeCredentialMock).not.toHaveBeenCalled();
    expect(fetchAnthropicModelsMock).not.toHaveBeenCalled();
  });

  it('leaves a curated model to the static table, without a lookup', async () => {
    await expect(reportedLevels('claude-haiku-4-5')).resolves.toBeUndefined();
    expect(fetchAnthropicModelsMock).not.toHaveBeenCalled();
  });

  it('reports no tiers when the list cannot be fetched', async () => {
    fetchAnthropicModelsMock.mockResolvedValue(null);

    // Fails closed: no evidence means no `--effort`, never a guessed level.
    await expect(reportedLevels('claude-opus-9')).resolves.toEqual([]);
  });

  it('shares one catalog fetch between lookups for the same account', async () => {
    fetchAnthropicModelsMock.mockResolvedValue([
      { id: 'claude-opus-9', displayName: 'Opus 9', capabilities: effortCapabilities(['low', 'high']) },
    ]);

    await Promise.all([reportedLevels('claude-opus-9'), reportedLevels('claude-opus-9')]);
    await reportedLevels('claude-opus-9');

    expect(fetchAnthropicModelsMock).toHaveBeenCalledTimes(1);
  });
});
