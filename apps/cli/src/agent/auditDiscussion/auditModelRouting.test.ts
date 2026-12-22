import { describe, expect, it } from 'vitest';
import {
  buildAcpConfigOptionOverridesV1,
  DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1,
  type AuditDiscussionSettingsV1,
} from '@piggercode/protocol';
import type { AgentModelDescriptor } from '@piggercode/agents';

import {
  AgyReasoningEffortOverrideError,
  createAuditRoundExecutor,
  resolveAuditPresetForAccount,
  type AuditAccountLeaseAdapter,
} from './auditModelRouting';

const CLAUDE_MODELS: readonly AgentModelDescriptor[] = [
  {
    id: 'claude-opus-5-5',
    name: 'Opus 5.5',
    modelOptions: [
      {
        id: 'reasoning_effort',
        name: 'Thinking',
        type: 'select',
        currentValue: 'high',
        options: [
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
          { value: 'high', name: 'High' },
          { value: 'xhigh', name: 'XHigh' },
        ],
      },
    ],
  },
  {
    id: 'claude-sonnet-5-5',
    name: 'Sonnet 5.5',
    modelOptions: [
      {
        id: 'reasoning_effort',
        name: 'Thinking',
        type: 'select',
        currentValue: 'medium',
        options: [
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
          { value: 'high', name: 'High' },
        ],
      },
    ],
  },
];

const AGY_MODELS: readonly AgentModelDescriptor[] = [
  { id: 'gemini-4-carbon-low', name: 'Gemini 4 Carbon (Low)' },
  { id: 'gemini-4-carbon-high', name: 'Gemini 4 Carbon (High)' },
];

describe('auditModelRouting (U1b)', () => {
  it('resolves 3x2 custom presets against account capabilities, visibly falls back to Auto with badge, and rejects agy reasoning_effort', () => {
    const validResolved = resolveAuditPresetForAccount({
      agentId: 'claude',
      tier: 'high',
      preset: {
        mode: 'custom',
        modelId: 'claude-opus-5-5',
        sessionConfigOptionOverrides: buildAcpConfigOptionOverridesV1({
          updatedAt: 1,
          overrides: { reasoning_effort: { updatedAt: 1, value: 'xhigh' } },
        }),
      },
      availableModels: CLAUDE_MODELS,
    });
    expect(validResolved.modelId).toBe('claude-opus-5-5');
    expect(validResolved.reasoningEffort).toBe('xhigh');
    expect(validResolved.badges).toEqual([]);

    // Custom model unavailable on selected account -> visible fallback to same-tier Auto + badge
    const missingModelFallback = resolveAuditPresetForAccount({
      agentId: 'claude',
      tier: 'standard',
      preset: {
        mode: 'custom',
        modelId: 'claude-nonexistent-99',
        sessionConfigOptionOverrides: buildAcpConfigOptionOverridesV1({
          updatedAt: 1,
          overrides: { reasoning_effort: { updatedAt: 1, value: 'high' } },
        }),
      },
      availableModels: CLAUDE_MODELS,
    });
    expect(missingModelFallback.badges).toContain('preset_fallback_to_auto');
    expect(missingModelFallback.fallbackReason).toContain('claude-nonexistent-99');
    expect(missingModelFallback.modelId).toBe('claude-sonnet-5-5');
    expect(missingModelFallback.reasoningEffort).toBe('medium');

    // agy rejects reasoning_effort overrides explicitly
    expect(() =>
      resolveAuditPresetForAccount({
        agentId: 'agy',
        tier: 'high',
        preset: {
          mode: 'custom',
          modelId: 'gemini-4-carbon-high',
          sessionConfigOptionOverrides: buildAcpConfigOptionOverridesV1({
            updatedAt: 1,
            overrides: { reasoning_effort: { updatedAt: 1, value: 'high' } },
          }),
        },
        availableModels: AGY_MODELS,
      }),
    ).toThrow(AgyReasoningEffortOverrideError);
  });

  it('retries a single transient 429 once, and cascades on 2nd 429 or usage_limit through cross-provider to isolated same-provider adversarial', async () => {
    let claudeCalls = 0;
    let codexCalls = 0;
    let agyCalls = 0;
    let activeLeases = 0;

    const leaseAdapter: AuditAccountLeaseAdapter = {
      listCandidates: async (agentId) => {
        if (agentId === 'agy') {
          return [{ accountId: 'agy-healthy', lowestRemainingPercent: 62, availableModels: AGY_MODELS }];
        }
        return [{ accountId: `${agentId}-main`, lowestRemainingPercent: 50, availableModels: CLAUDE_MODELS }];
      },
      acquireLease: async ({ agentId, preferredAccountId }) => {
        activeLeases += 1;
        return {
          accountId: preferredAccountId ?? `${agentId}-main`,
          lowestRemainingPercent: agentId === 'agy' ? 62 : 50,
          availableModels: agentId === 'agy' ? AGY_MODELS : CLAUDE_MODELS,
          release: async () => {
            activeLeases -= 1;
          },
        };
      },
    };

    // Case A: Single 429 on claude retries once and succeeds!
    const executorRetrySuccess = createAuditRoundExecutor({
      getSettings: () => DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1,
      getPrimaryModelInfo: () => ({ modelId: 'gemini-4-carbon-low', reasoningEffort: null }),
      leaseAdapter,
      sleep: async () => undefined,
      runPrompt: async ({ agentId }) => {
        if (agentId === 'claude') {
          claudeCalls += 1;
          if (claudeCalls === 1) {
            const err = new Error('HTTP 429 Too Many Requests (Retry-After: 1)');
            throw err;
          }
          return '{"verdict":"no_material_issues","summary":"Recovered after transient 429","points":[]}';
        }
        throw new Error('Unexpected backend');
      },
    });

    const retryRes = await executorRetrySuccess({
      sessionId: 'sess-1',
      discussionId: 'disc-1',
      primaryAgentId: 'agy',
      tier: 'standard',
      round: 1,
      buildPrompt: () => 'prompt',
      signal: new AbortController().signal,
    });
    expect(claudeCalls).toBe(2);
    expect(retryRes).toHaveLength(1);
    expect(retryRes[0]?.outcome).toBe('succeeded');
    expect(activeLeases).toBe(0);

    // Case B: claude hits consecutive 429s -> cascades to codex (hits usage_limit) -> cascades to agy same-provider adversarial with distinct model!
    claudeCalls = 0;
    const capturedCalls: Array<{ agentId: string; modelId?: string; prompt: string }> = [];
    const executorCascade = createAuditRoundExecutor({
      getSettings: (): AuditDiscussionSettingsV1 => DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1,
      getPrimaryModelInfo: () => ({ modelId: 'gemini-4-carbon-low', reasoningEffort: null }),
      leaseAdapter,
      sleep: async () => undefined,
      runPrompt: async ({ agentId, modelId, prompt }) => {
        capturedCalls.push({ agentId, modelId, prompt });
        if (agentId === 'claude') {
          claudeCalls += 1;
          throw new Error('429 rate_limit_error');
        }
        if (agentId === 'codex') {
          codexCalls += 1;
          throw new Error('RESOURCE_EXHAUSTED: You have hit your usage_limit');
        }
        agyCalls += 1;
        return '{"verdict":"no_material_issues","summary":"Same-provider adversarial pass","points":[]}';
      },
    });

    const cascadeRes = await executorCascade({
      sessionId: 'sess-1',
      discussionId: 'disc-2',
      primaryAgentId: 'agy',
      tier: 'standard',
      round: 1,
      buildPrompt: ({ sameProviderAdversarial }) =>
        sameProviderAdversarial ? 'CHARTER:SAME_PROVIDER_ADVERSARIAL' : 'NORMAL',
      signal: new AbortController().signal,
    });

    expect(claudeCalls).toBe(2); // initial + 1 retry
    expect(codexCalls).toBe(1); // usage_limit does not retry
    expect(agyCalls).toBe(1);
    expect(activeLeases).toBe(0);
    const cascadeResLast = cascadeRes.at(-1);
    expect(cascadeResLast?.outcome).toBe('succeeded');
    if (cascadeResLast?.outcome === 'succeeded') {
      expect(cascadeResLast.participant.effectiveAgentId).toBe('agy');
      expect(cascadeResLast.participant.sameProviderAdversarial).toBe(true);
      expect(cascadeResLast.participant.badges).toContain('same_provider_adversarial');
      // Picked distinct model from primary's gemini-4-carbon-low!
      expect(cascadeResLast.participant.effectiveModelId).toBe('gemini-4-carbon-high');
    }
    expect(capturedCalls[capturedCalls.length - 1]?.prompt).toBe('CHARTER:SAME_PROVIDER_ADVERSARIAL');
  });

  it('prefers >=15% same-provider accounts, skips <15% reserve-floor accounts without blocking for user input, and allows unknown quota with badge', async () => {
    let activeLeases = 0;
    let poolMode: 'healthy_available' | 'low_acct_a' | 'unknown_quota' = 'healthy_available';

    const leaseAdapter: AuditAccountLeaseAdapter = {
      listCandidates: async (agentId) => {
        if (agentId !== 'claude') return [];
        if (poolMode === 'healthy_available') {
          return [
            { accountId: 'claude-low', lowestRemainingPercent: 8, availableModels: CLAUDE_MODELS },
            { accountId: 'claude-healthy', lowestRemainingPercent: 44, availableModels: CLAUDE_MODELS },
          ];
        }
        if (poolMode === 'low_acct_a') {
          return [{ accountId: 'claude-acct-a', lowestRemainingPercent: 11, availableModels: CLAUDE_MODELS }];
        }
        return [{ accountId: 'claude-unknown', lowestRemainingPercent: null, availableModels: CLAUDE_MODELS }];
      },
      acquireLease: async ({ preferredAccountId }) => {
        activeLeases += 1;
        const accountId = preferredAccountId ?? 'claude-acct-a';
        const pct =
          accountId === 'claude-healthy'
            ? 44
            : accountId === 'claude-low'
              ? 8
              : accountId === 'claude-acct-a'
                ? 11
                : null;
        return {
          accountId,
          lowestRemainingPercent: pct,
          availableModels: CLAUDE_MODELS,
          release: async () => {
            activeLeases -= 1;
          },
        };
      },
    };

    const runCalls: string[] = [];
    const executor = createAuditRoundExecutor({
      getSettings: () => DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1,
      getPrimaryModelInfo: () => ({ modelId: 'claude-sonnet-5-5', reasoningEffort: 'medium' }),
      leaseAdapter,
      sleep: async () => undefined,
      runPrompt: async ({ agentId, accountId }) => {
        if (agentId !== 'claude') {
          throw new Error('Cross-provider not logged in');
        }
        runCalls.push(accountId ?? 'none');
        return '{"verdict":"no_material_issues","summary":"ok","points":[]}';
      },
    });

    // 1. Healthy >=15% account in pool is preferred automatically!
    const healthyRes = await executor({
      sessionId: 'sess-1',
      discussionId: 'disc-r1',
      primaryAgentId: 'claude',
      tier: 'standard',
      round: 1,
      buildPrompt: () => 'p',
      signal: new AbortController().signal,
    });
    const healthyResLast = healthyRes.at(-1);
    expect(healthyResLast?.outcome).toBe('succeeded');
    expect(runCalls).toEqual(['claude-healthy']);
    expect(activeLeases).toBe(0);

    // 2. Only <15% same-provider account A available -> releases lease BEFORE spawning and returns unavailable (never blocks in reserve_guard!)
    poolMode = 'low_acct_a';
    runCalls.length = 0;
    const guardA = await executor({
      sessionId: 'sess-1',
      discussionId: 'disc-r2',
      primaryAgentId: 'claude',
      tier: 'standard',
      round: 1,
      buildPrompt: () => 'p',
      signal: new AbortController().signal,
    });
    const guardALast = guardA.at(-1);
    expect(guardALast?.outcome).toBe('unavailable');
    if (guardALast?.outcome === 'unavailable') {
      expect(guardALast.reason).toMatch(/15%|reserve/i);
    }
    expect(runCalls).toEqual([]);
    expect(activeLeases).toBe(0);

    // 3. Unknown quota (null) proceeds without blocking and attaches 'quota_unknown' badge
    poolMode = 'unknown_quota';
    const unknownRes = await executor({
      sessionId: 'sess-1',
      discussionId: 'disc-r3',
      primaryAgentId: 'claude',
      tier: 'standard',
      round: 1,
      buildPrompt: () => 'p',
      signal: new AbortController().signal,
    });
    const unknownResLast = unknownRes.at(-1);
    expect(unknownResLast?.outcome).toBe('succeeded');
    if (unknownResLast?.outcome === 'succeeded') {
      expect(unknownResLast.participant.badges).toContain('quota_unknown');
    }
    expect(activeLeases).toBe(0);
  });

  it('routes explicit slotsByTier selections (explicit provider+model+effort, high 1-slot off, and a slot naming the primary vendor waits for the others)', async () => {
    const calls: Array<{ slotId: string; agentId: string; modelId?: string; effort?: string | null; prompt: string }> = [];
    const customSettings: AuditDiscussionSettingsV1 = {
      ...DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1,
      defaultEnabled: true,
      slotsByTier: {
        standard: {
          slot1: {
            targetMode: 'provider',
            agentId: 'codex',
            modelMode: 'custom',
            modelId: 'gpt-5.4',
            sessionConfigOptionOverrides: buildAcpConfigOptionOverridesV1({
              updatedAt: 1,
              overrides: { reasoning_effort: { updatedAt: 1, value: 'high' } },
            }),
          },
        },
        high: {
          slot1: {
            targetMode: 'provider',
            agentId: 'claude',
            modelMode: 'custom',
            modelId: 'claude-opus-4-6',
            sessionConfigOptionOverrides: buildAcpConfigOptionOverridesV1({
              updatedAt: 1,
              overrides: { reasoning_effort: { updatedAt: 1, value: 'high' } },
            }),
          },
          slot2: {
            targetMode: 'off',
            modelMode: 'auto',
          },
        },
      },
    } as any;

    const executor = createAuditRoundExecutor({
      getSettings: () => customSettings,
      getPrimaryModelInfo: () => ({ modelId: 'gpt-5.4', reasoningEffort: 'medium' }),
      leaseAdapter: {
        listCandidates: async (agentId) => [{ accountId: `${agentId}-1`, lowestRemainingPercent: 80 }],
        acquireLease: async ({ agentId }) => ({
          accountId: `${agentId}-1`,
          lowestRemainingPercent: 80,
          release: async () => undefined,
        }),
      },
      runPrompt: async (p) => {
        calls.push({
          slotId: p.slotId,
          agentId: p.agentId,
          modelId: p.modelId,
          effort: p.sessionConfigOptionOverrides?.overrides?.reasoning_effort?.value as string | undefined ?? null,
          prompt: p.prompt,
        });
        return '{"verdict":"no_material_issues","summary":"ok","points":[]}';
      },
    });

    // 1. Primary is codex and standard slot1 names codex: another vendor (Claude) audits first.
    const stdRes = await executor({
      sessionId: 'sess-slot',
      discussionId: 'disc-slot-1',
      primaryAgentId: 'codex',
      tier: 'standard',
      round: 1,
      buildPrompt: ({ sameProviderAdversarial }) => `same=${sameProviderAdversarial}`,
      signal: new AbortController().signal,
    });
    expect(stdRes).toHaveLength(1);
    expect(stdRes[0]?.outcome).toBe('succeeded');
    if (stdRes[0]?.outcome === 'succeeded') {
      expect(stdRes[0].participant.effectiveAgentId).toBe('claude');
      expect(stdRes[0].participant.sameProviderAdversarial).toBe(false);
    }
    expect(calls.map((c) => c.agentId)).toEqual(['claude']);
    expect(calls[0]?.prompt).toBe('same=false');

    // 2. High tier with slot2 = 'off' runs ONLY auditor-1 (claude-opus-4-6)
    calls.length = 0;
    const highSingle = await executor({
      sessionId: 'sess-slot',
      discussionId: 'disc-slot-2',
      primaryAgentId: 'agy',
      tier: 'high',
      round: 1,
      buildPrompt: ({ sameProviderAdversarial }) => `same=${sameProviderAdversarial}`,
      signal: new AbortController().signal,
    });
    expect(highSingle).toHaveLength(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      slotId: 'auditor-1',
      agentId: 'claude',
      modelId: 'claude-opus-4-6',
      effort: 'high',
      prompt: 'same=false',
    });
  });

  it('resolves cold-fallback Claude staticModels, forwards Auto-slot reasoning_effort with tier-default clamp fallback, and never emits "default" modelId on unprobed agy/codex', async () => {
    // 1. Unprobed production Claude Auto selects concrete curated static model + applies Auto effort override
    const unprobedClaudeAuto = resolveAuditPresetForAccount({
      agentId: 'claude',
      tier: 'standard',
      preset: {
        mode: 'auto',
        sessionConfigOptionOverrides: buildAcpConfigOptionOverridesV1({
          updatedAt: 1,
          overrides: { reasoning_effort: { updatedAt: 1, value: 'xhigh' } },
        }),
      },
    });
    expect(unprobedClaudeAuto.modelId).toBe('claude-sonnet-5-6');
    // The newest Opus reads a high-tier audit even when the older one is still listed first.
    expect(resolveAuditPresetForAccount({
      agentId: 'claude',
      tier: 'high',
      preset: { mode: 'auto' },
      availableModels: [{ id: 'claude-opus-5-5', name: 'Opus 5.5' }, { id: 'claude-opus-5-6', name: 'Opus 5.6' }],
    }).modelId).toBe('claude-opus-5-6');
    expect(unprobedClaudeAuto.reasoningEffort).toBe('xhigh');
    expect(
      unprobedClaudeAuto.sessionConfigOptionOverrides?.overrides.reasoning_effort?.value,
    ).toBe('xhigh');

    // 2. Rejected user effort on Auto tries tier default ('high') before model currentValue ('medium')
    const clampedToTierDefault = resolveAuditPresetForAccount({
      agentId: 'codex',
      tier: 'high',
      preset: {
        mode: 'auto',
        sessionConfigOptionOverrides: buildAcpConfigOptionOverridesV1({
          updatedAt: 1,
          overrides: { reasoning_effort: { updatedAt: 1, value: 'xhigh' } },
        }),
      },
      availableModels: [
        {
          id: 'gpt-5.4-mini',
          name: 'GPT-5.4 Mini',
          modelOptions: [
            {
              id: 'reasoning_effort',
              name: 'Thinking',
              type: 'select',
              currentValue: 'medium',
              options: [
                { value: 'low', name: 'Low' },
                { value: 'medium', name: 'Medium' },
                { value: 'high', name: 'High' },
              ],
            },
          ],
        },
      ],
    });
    expect(clampedToTierDefault.reasoningEffort).toBe('high');

    // 3. End-to-end executor: Auto provider slot with effort reaches runPrompt, and unprobed agy fallback never sets modelId='default'
    const runCalls: Array<{ agentId: string; modelId?: string; effort?: string | null }> = [];
    const autoSlotSettings: AuditDiscussionSettingsV1 = {
      ...DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1,
      slotsByTier: {
        ...DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1.slotsByTier,
        standard: {
          slot1: {
            targetMode: 'provider',
            agentId: 'claude',
            modelMode: 'auto',
            sessionConfigOptionOverrides: buildAcpConfigOptionOverridesV1({
              updatedAt: 1,
              overrides: { reasoning_effort: { updatedAt: 1, value: 'xhigh' } },
            }),
          },
        },
      },
    };

    let failCrossProviders = false;
    let currentPrimaryModelId: string | null = null;
    const executor = createAuditRoundExecutor({
      getSettings: () => autoSlotSettings,
      getPrimaryModelInfo: () => ({ modelId: currentPrimaryModelId, reasoningEffort: null }),
      leaseAdapter: {
        listCandidates: async (agentId) => [{ accountId: `${agentId}-native`, lowestRemainingPercent: 90 }],
        acquireLease: async ({ agentId }) => ({
          accountId: `${agentId}-native`,
          lowestRemainingPercent: 90,
          release: async () => undefined,
        }),
      },
      runPrompt: async (p) => {
        if (failCrossProviders && p.agentId !== 'agy') {
          throw new Error('usage_limit: exhausted');
        }
        runCalls.push({
          agentId: p.agentId,
          modelId: p.modelId,
          effort: (p.sessionConfigOptionOverrides?.overrides.reasoning_effort?.value as string | undefined) ?? null,
        });
        return '{"verdict":"no_material_issues","summary":"ok","points":[]}';
      },
    });

    const autoEffortRes = await executor({
      sessionId: 'sess-auto-eff',
      discussionId: 'disc-auto-eff-1',
      primaryAgentId: 'agy',
      tier: 'standard',
      round: 1,
      buildPrompt: () => 'p',
      signal: new AbortController().signal,
    });
    expect(autoEffortRes[0]?.outcome).toBe('succeeded');
    expect(runCalls[0]).toEqual({
      agentId: 'claude',
      modelId: 'claude-sonnet-5-6',
      effort: 'xhigh',
    });

    // Unprobed agy same-provider fallback (null or 'default' primary modelId) must leave modelId undefined (never 'default')
    for (const primaryId of [null, 'default']) {
      currentPrimaryModelId = primaryId;
      runCalls.length = 0;
      failCrossProviders = true;
      const agyFallbackRes = await executor({
        sessionId: 'sess-auto-eff',
        discussionId: `disc-auto-eff-2-${primaryId ?? 'null'}`,
        primaryAgentId: 'agy',
        tier: 'standard',
        round: 1,
        buildPrompt: () => 'p',
        signal: new AbortController().signal,
      });
      const agyFallbackResLast = agyFallbackRes.at(-1);
      expect(agyFallbackResLast?.outcome).toBe('succeeded');
      expect(runCalls[0]).toEqual({
        agentId: 'agy',
        modelId: undefined,
        effort: null,
      });
    }
  });

  it('high tier: the auditor that answers audits alone; a same-provider stand-in runs only when neither can', async () => {
    let activeLeases = 0;
    const modelsFor = (agentId: string): readonly AgentModelDescriptor[] =>
      agentId === 'agy' ? AGY_MODELS : agentId === 'claude' ? CLAUDE_MODELS : [];
    const leaseAdapter: AuditAccountLeaseAdapter = {
      listCandidates: async (agentId) => [
        { accountId: `${agentId}-main`, lowestRemainingPercent: 60, availableModels: modelsFor(agentId) },
      ],
      acquireLease: async ({ agentId, preferredAccountId }) => {
        activeLeases += 1;
        return {
          accountId: preferredAccountId ?? `${agentId}-main`,
          lowestRemainingPercent: 60,
          availableModels: modelsFor(agentId),
          release: async () => {
            activeLeases -= 1;
          },
        };
      },
    };

    let outOfQuota = new Set<string>();
    const calls: Array<{ agentId: string; prompt: string }> = [];
    const executor = createAuditRoundExecutor({
      getSettings: () => DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1,
      getPrimaryModelInfo: () => ({ modelId: 'claude-opus-5-5', reasoningEffort: null }),
      leaseAdapter,
      sleep: async () => undefined,
      runPrompt: async ({ agentId, prompt }) => {
        calls.push({ agentId, prompt });
        if (outOfQuota.has(agentId)) {
          throw new Error('RESOURCE_EXHAUSTED: You have hit your usage_limit');
        }
        return '{"verdict":"no_material_issues","summary":"ok","points":[]}';
      },
    });
    const runRound = (discussionId: string) =>
      executor({
        sessionId: 'sess-high-alone',
        discussionId,
        primaryAgentId: 'claude',
        tier: 'high',
        round: 1,
        buildPrompt: ({ sameProviderAdversarial }) => `same=${sameProviderAdversarial}`,
        signal: new AbortController().signal,
      });

    // Codex out: Gemini (agy) audits alone and Claude is never asked to stand in.
    outOfQuota = new Set(['codex']);
    const geminiAlone = await runRound('disc-high-alone-1');
    expect(calls.map((c) => c.agentId).sort()).toEqual(['agy', 'codex']);
    expect(geminiAlone.map((r) => r.outcome)).toEqual(['unavailable', 'succeeded']);
    const codexOut = geminiAlone[0];
    expect(codexOut?.outcome === 'unavailable' ? codexOut.reason : null).toMatch(/^codex /);
    const lone = geminiAlone[1];
    expect(lone?.outcome === 'succeeded' ? lone.participant.effectiveAgentId : null).toBe('agy');
    expect(lone?.outcome === 'succeeded' ? lone.participant.slotId : null).toBe('auditor-2');
    expect(lone?.outcome === 'succeeded' ? lone.participant.sameProviderAdversarial : null).toBe(false);
    expect(activeLeases).toBe(0);

    // Gemini out: Codex audits alone.
    outOfQuota = new Set(['agy']);
    calls.length = 0;
    const codexAlone = await runRound('disc-high-alone-2');
    expect(calls.map((c) => c.agentId).sort()).toEqual(['agy', 'codex']);
    expect(codexAlone.map((r) => r.outcome)).toEqual(['succeeded', 'unavailable']);
    const loneCodex = codexAlone[0];
    expect(loneCodex?.outcome === 'succeeded' ? loneCodex.participant.effectiveAgentId : null).toBe('codex');
    expect(activeLeases).toBe(0);

    // Both out: one isolated same-provider Claude model stands in, and both reasons stay in the results.
    outOfQuota = new Set(['codex', 'agy']);
    calls.length = 0;
    const lastResort = await runRound('disc-high-alone-3');
    expect(lastResort.map((r) => r.outcome)).toEqual(['unavailable', 'unavailable', 'succeeded']);
    const standIn = lastResort[2];
    expect(standIn?.outcome === 'succeeded' ? standIn.participant.effectiveAgentId : null).toBe('claude');
    expect(standIn?.outcome === 'succeeded' ? standIn.participant.slotId : null).toBe('auditor-1');
    expect(standIn?.outcome === 'succeeded' ? standIn.participant.sameProviderAdversarial : null).toBe(true);
    expect(calls.filter((c) => c.agentId === 'claude')).toHaveLength(1);
    expect(calls[calls.length - 1]?.prompt).toBe('same=true');
    expect(activeLeases).toBe(0);
  });
  it('audits with another vendor first: agy never runs the primary vendor\'s models, and an own-vendor auditor runs last', async () => {
    const AGY_MIXED: readonly AgentModelDescriptor[] = [
      { id: 'claude-opus-5-5-medium', name: 'Claude Opus 5.5 (Medium)' },
      { id: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
      { id: 'gemini-4-neon-medium', name: 'Gemini 4 Neon (Medium)' },
      { id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
    ];
    let agyModels: readonly AgentModelDescriptor[] = AGY_MIXED;
    let outOfQuota = new Set<string>();
    let primaryModelId: string | null = 'claude-opus-5-5';
    let settings: AuditDiscussionSettingsV1 = DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1;
    const calls: Array<{ agentId: string; modelId?: string; prompt: string }> = [];
    const executor = createAuditRoundExecutor({
      getSettings: () => settings,
      getPrimaryModelInfo: () => ({ modelId: primaryModelId, reasoningEffort: null }),
      leaseAdapter: {
        listCandidates: async (agentId) => [{ accountId: `${agentId}-1`, lowestRemainingPercent: 80 }],
        acquireLease: async ({ agentId }) => ({
          accountId: `${agentId}-1`,
          lowestRemainingPercent: 80,
          ...(agentId === 'agy' ? { availableModels: agyModels } : agentId === 'claude' ? { availableModels: CLAUDE_MODELS } : {}),
          release: async () => undefined,
        }),
      },
      sleep: async () => undefined,
      runPrompt: async ({ agentId, modelId, prompt }) => {
        calls.push({ agentId, modelId, prompt });
        if (outOfQuota.has(agentId)) throw new Error('usage_limit: exhausted');
        return '{"verdict":"no_material_issues","summary":"ok","points":[]}';
      },
    });
    const run = (primaryAgentId: 'claude' | 'codex' | 'agy', tier: 'standard' | 'high' = 'standard') =>
      executor({
        sessionId: 'sess-vendor',
        discussionId: `disc-vendor-${calls.length}`,
        primaryAgentId,
        tier,
        round: 1,
        buildPrompt: ({ sameProviderAdversarial }) => `same=${sameProviderAdversarial}`,
        signal: new AbortController().signal,
      });
    const winner = (res: Awaited<ReturnType<typeof run>>) => {
      const hit = res.find((r) => r.outcome === 'succeeded');
      return hit?.outcome === 'succeeded' ? hit.participant : null;
    };

    // 1. Claude primary, Codex out: Gemini audits on a Gemini model, never on agy's Claude models.
    outOfQuota = new Set(['codex']);
    const viaGemini = winner(await run('claude'));
    expect(viaGemini?.effectiveAgentId).toBe('agy');
    expect(viaGemini?.effectiveModelId).toBe('gemini-4-neon-medium');
    expect(viaGemini?.sameProviderAdversarial).toBe(false);
    expect(calls.some((c) => c.agentId === 'agy' && /^claude/.test(c.modelId ?? ''))).toBe(false);

    // 2. agy cannot list its models: it is not run on an unknown default model; the own vendor runs last.
    agyModels = [];
    calls.length = 0;
    const noList = await run('claude');
    expect(calls.map((c) => c.agentId)).toEqual(['codex', 'claude']);
    expect(winner(noList)?.sameProviderAdversarial).toBe(true);
    expect(noList.some((r) => r.outcome === 'unavailable' && /agy/.test(r.reason))).toBe(true);
    agyModels = AGY_MIXED;

    // 3. agy primary started on a Claude model: Codex and Gemini audit before any Claude auditor.
    primaryModelId = 'claude-opus-5-5';
    outOfQuota = new Set();
    calls.length = 0;
    const agyOnClaude = winner(await run('agy'));
    expect(agyOnClaude?.effectiveAgentId).toBe('codex');
    expect(agyOnClaude?.sameProviderAdversarial).toBe(false);
    outOfQuota = new Set(['codex']);
    calls.length = 0;
    const agyOnClaudeGemini = winner(await run('agy'));
    expect(calls.map((c) => c.agentId)).toEqual(['codex', 'agy']);
    expect(agyOnClaudeGemini?.effectiveModelId).toBe('gemini-4-neon-medium');
    const agyOnClaudeHigh = await run('agy', 'high');
    expect(agyOnClaudeHigh.every((r) => r.outcome !== 'succeeded' || r.participant.effectiveAgentId !== 'claude')).toBe(true);

    // 4. A slot set to the primary's own vendor still lets the other vendors audit first.
    primaryModelId = 'claude-opus-5-5';
    outOfQuota = new Set();
    settings = {
      ...DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1,
      slotsByTier: {
        standard: { slot1: { targetMode: 'provider', agentId: 'claude', modelMode: 'auto' } },
        high: {
          slot1: { targetMode: 'provider', agentId: 'claude', modelMode: 'auto' },
          slot2: { targetMode: 'provider', agentId: 'agy', modelMode: 'auto' },
        },
      },
    };
    calls.length = 0;
    const ownSlot = winner(await run('claude'));
    expect(ownSlot?.effectiveAgentId).toBe('codex');
    expect(calls.map((c) => c.agentId)).toEqual(['codex']);
    calls.length = 0;
    const ownSlotHigh = await run('claude', 'high');
    expect(calls.map((c) => c.agentId).sort()).toEqual(['agy', 'codex']);
    expect(ownSlotHigh.map((r) => r.outcome)).toEqual(['succeeded', 'succeeded']);

    // 5. Both high-tier slots naming Codex still send both other vendors.
    settings = {
      ...DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1,
      slotsByTier: {
        ...DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1.slotsByTier,
        high: {
          slot1: { targetMode: 'provider', agentId: 'codex', modelMode: 'auto' },
          slot2: { targetMode: 'provider', agentId: 'codex', modelMode: 'auto' },
        },
      },
    };
    calls.length = 0;
    await run('claude', 'high');
    expect(calls.map((c) => c.agentId).sort()).toEqual(['agy', 'codex']);
  });

  it('judges an agy login by the limits of the model it would run, and lets agy audit a Gemini primary on another vendor\'s model', async () => {
    const listed: readonly AgentModelDescriptor[] = [
      { id: 'gemini-4-neon-medium', name: 'Gemini 4 Neon (Medium)' },
      { id: 'gemini-pro-orchestrator-argon', name: 'Orchestrator (Argon)' },
      { id: 'gpt-oss-120b-medium', name: 'GPT-OSS 120B (Medium)' },
    ];
    const percentFor = (modelId: string | null): number =>
      modelId?.includes('argon') ? 0 : modelId?.startsWith('gpt') ? 40 : 70;
    let settings: AuditDiscussionSettingsV1 = DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1;
    const calls: Array<{ agentId: string; modelId?: string }> = [];
    const executor = createAuditRoundExecutor({
      getSettings: () => settings,
      getPrimaryModelInfo: () => ({ modelId: 'claude-opus-5-5', reasoningEffort: null }),
      leaseAdapter: {
        listCandidates: async (agentId) => [{ accountId: `${agentId}-1`, lowestRemainingPercent: agentId === 'agy' ? 70 : null }],
        acquireLease: async ({ agentId }) => ({
          accountId: `${agentId}-1`,
          lowestRemainingPercent: agentId === 'agy' ? 0 : null,
          ...(agentId === 'agy' ? { availableModels: listed, remainingPercentForModel: percentFor } : {}),
          release: async () => undefined,
        }),
      },
      sleep: async () => undefined,
      runPrompt: async ({ agentId, modelId }) => {
        calls.push({ agentId, modelId });
        if (agentId === 'codex') throw new Error('usage_limit: exhausted');
        return '{"verdict":"no_material_issues","summary":"ok","points":[]}';
      },
    });
    const run = (primaryAgentId: 'claude' | 'agy') =>
      executor({
        sessionId: 'sess-agy-quota',
        discussionId: `disc-agy-quota-${calls.length}`,
        primaryAgentId,
        tier: 'standard',
        round: 1,
        buildPrompt: () => 'p',
        signal: new AbortController().signal,
      });

    // The login's lowest limit (a spent one) is not the Gemini model's: agy audits on Gemini.
    await run('claude');
    expect(calls).toEqual([{ agentId: 'codex' }, { agentId: 'agy', modelId: 'gemini-4-neon-medium' }]);

    // A preset on the Argon model, whose own limit is spent: agy is skipped, the reason kept.
    settings = {
      ...DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1,
      slotsByTier: {
        ...DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1.slotsByTier,
        standard: {
          slot1: { targetMode: 'provider', agentId: 'agy', modelMode: 'custom', modelId: 'gemini-pro-orchestrator-argon' },
        },
      },
    };
    calls.length = 0;
    const argonSpent = await run('claude');
    expect(calls.some((c) => c.modelId === 'gemini-pro-orchestrator-argon')).toBe(false);
    expect(argonSpent.some((r) => r.outcome === 'unavailable' && /agy/.test(r.reason) && /0%|quota/.test(r.reason))).toBe(true);

    // A Gemini primary: after Claude and Codex, agy audits on a model of another vendor before any Gemini one.
    settings = DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1;
    calls.length = 0;
    const failing = new Set(['claude', 'codex']);
    const geminiExecutor = createAuditRoundExecutor({
      getSettings: () => settings,
      getPrimaryModelInfo: () => ({ modelId: 'gemini-4-neon-high', reasoningEffort: null }),
      leaseAdapter: {
        listCandidates: async (agentId) => [{ accountId: `${agentId}-1`, lowestRemainingPercent: 70 }],
        acquireLease: async ({ agentId }) => ({
          accountId: `${agentId}-1`,
          lowestRemainingPercent: 70,
          ...(agentId === 'agy' ? { availableModels: listed, remainingPercentForModel: percentFor } : {}),
          release: async () => undefined,
        }),
      },
      sleep: async () => undefined,
      runPrompt: async ({ agentId, modelId }) => {
        calls.push({ agentId, modelId });
        if (failing.has(agentId)) throw new Error('usage_limit: exhausted');
        return '{"verdict":"no_material_issues","summary":"ok","points":[]}';
      },
    });
    const geminiRes = await geminiExecutor({
      sessionId: 'sess-agy-quota',
      discussionId: 'disc-agy-gemini',
      primaryAgentId: 'agy',
      tier: 'standard',
      round: 1,
      buildPrompt: ({ sameProviderAdversarial }) => `same=${sameProviderAdversarial}`,
      signal: new AbortController().signal,
    });
    expect(calls.map((c) => c.agentId)).toEqual(['claude', 'codex', 'agy']);
    expect(calls[2]?.modelId).toBe('gpt-oss-120b-medium');
    const geminiLast = geminiRes.at(-1);
    expect(geminiLast?.outcome === 'succeeded' ? geminiLast.participant.sameProviderAdversarial : null).toBe(false);
  });

  it('runs a saved agy model card id as its listed variant for the tier', () => {
    const listed: readonly AgentModelDescriptor[] = [
      { id: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
      { id: 'gemini-4-neon-medium', name: 'Gemini 4 Neon (Medium)' },
      { id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
    ];
    for (const [tier, expected] of [['standard', 'gemini-4-neon-medium'], ['high', 'gemini-4-neon-high']] as const) {
      const resolved = resolveAuditPresetForAccount({
        agentId: 'agy',
        tier,
        preset: { mode: 'custom', modelId: 'gemini-4-neon' },
        availableModels: listed,
      });
      expect(resolved.modelId).toBe(expected);
      expect(resolved.badges).toEqual([]);
    }
  });
});
