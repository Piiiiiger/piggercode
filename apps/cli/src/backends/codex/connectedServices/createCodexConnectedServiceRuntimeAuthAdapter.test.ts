import { describe, expect, it, vi } from 'vitest';

import { buildConnectedServiceCredentialRecord } from '@piggercode/protocol';

import { createCodexConnectedServiceRuntimeAuthAdapter } from './createCodexConnectedServiceRuntimeAuthAdapter';

describe('createCodexConnectedServiceRuntimeAuthAdapter', () => {
  it('uses the direct live runtime apply owner', async () => {
    const adapter = createCodexConnectedServiceRuntimeAuthAdapter();
    const applyConnectedServiceAuthGeneration = vi.fn(async () => ({
      ok: true,
      appliedVia: 'direct_live_hot_auth',
      verification: { activeAccountId: 'acct' },
    }));
    const persistAuthStore = vi.fn(async () => {});
    const client = { request: vi.fn(async () => ({ ok: true })) };

    await expect(adapter.hotApply({
      target: { agentId: 'codex' },
      selection: {
        record: buildConnectedServiceCredentialRecord({
          now: 1_000,
          serviceId: 'openai-codex',
          profileId: 'work',
          kind: 'oauth',
          expiresAt: 2_000,
          oauth: {
            accessToken: 'access',
            refreshToken: 'refresh',
            idToken: 'id',
            scope: null,
            tokenType: null,
            providerAccountId: 'acct',
            providerEmail: 'codex-user@example.test',
          },
        }),
        client,
        applyConnectedServiceAuthGeneration,
        persistAuthStore,
        applyReason: 'usage_limit',
      },
    })).resolves.toEqual({
      applied: true,
      appliedVia: 'direct_live_hot_auth',
      verification: { activeAccountId: 'acct' },
    });

    expect(applyConnectedServiceAuthGeneration).toHaveBeenCalledWith(expect.objectContaining({
      serviceId: 'openai-codex',
      reason: 'usage_limit',
      authGeneration: expect.objectContaining({
        credential: expect.any(Object),
      }),
    }));
    expect(client.request).not.toHaveBeenCalled();
    expect(persistAuthStore).not.toHaveBeenCalled();
  });

  it('reports failed direct-live durability as an applied partial state without restarting', async () => {
    const adapter = createCodexConnectedServiceRuntimeAuthAdapter();
    const applyConnectedServiceAuthGeneration = vi.fn(async () => ({
      ok: true,
      appliedVia: 'direct_live_hot_auth',
      activeAccountId: 'acct_live',
      verification: {
        activeAccountId: 'acct_live',
        proofStrength: 'exact',
        source: 'applied_credential',
      },
      durability: {
        persisted: false,
        errorCode: 'auth_store_persistence_failed_after_live_apply',
      },
    }));

    await expect(adapter.hotApply({
      target: { agentId: 'codex' },
      selection: {
        record: buildConnectedServiceCredentialRecord({
          now: 1_000,
          serviceId: 'openai-codex',
          profileId: 'work',
          kind: 'oauth',
          expiresAt: 2_000,
          oauth: {
            accessToken: 'access',
            refreshToken: 'refresh',
            idToken: 'id',
            scope: null,
            tokenType: null,
            providerAccountId: 'acct_live',
            providerEmail: 'codex-user@example.test',
          },
        }),
        applyConnectedServiceAuthGeneration,
      },
    })).resolves.toEqual({
      applied: false,
      appliedVia: 'direct_live_hot_auth',
      activeAccountId: 'acct_live',
      partialState: 'runtime_auth_applied',
      reason: 'auth_store_persistence_failed_after_live_apply',
      error: 'auth_store_persistence_failed_after_live_apply',
      verification: {
        activeAccountId: 'acct_live',
        proofStrength: 'exact',
        source: 'applied_credential',
      },
      durability: {
        persisted: false,
        errorCode: 'auth_store_persistence_failed_after_live_apply',
      },
    });
  });

  it('threads the switch reason into runtime apply requests', async () => {
    const adapter = createCodexConnectedServiceRuntimeAuthAdapter();
    const applyConnectedServiceAuthGeneration = vi.fn(async () => ({
      ok: false,
      errorCode: 'refresh_selection_resync_failed',
      error: 'refresh_selection_resync_failed',
      recovery: 'restart_resume',
    }));

    await expect(adapter.hotApply({
      target: { agentId: 'codex' },
      selection: {
        serviceId: 'openai-codex',
        record: buildConnectedServiceCredentialRecord({
          now: 1_000,
          serviceId: 'openai-codex',
          profileId: 'work',
          kind: 'oauth',
          expiresAt: 2_000,
          oauth: {
            accessToken: 'access',
            refreshToken: 'refresh',
            idToken: 'id',
            scope: null,
            tokenType: null,
            providerAccountId: 'acct',
            providerEmail: 'codex-user@example.test',
          },
        }),
        applyConnectedServiceAuthGeneration,
        applyReason: 'same_provider_account_exhausted',
      },
    })).resolves.toEqual({
      applied: false,
      reason: 'refresh_selection_resync_failed',
      error: 'refresh_selection_resync_failed',
    });

    expect(applyConnectedServiceAuthGeneration).toHaveBeenCalledWith(expect.objectContaining({
      reason: 'same_provider_account_exhausted',
    }));
  });

  it('reports direct-live partial mutations without restarting the live runtime', async () => {
    const adapter = createCodexConnectedServiceRuntimeAuthAdapter();
    const applyConnectedServiceAuthGeneration = vi.fn(async () => ({
      ok: false,
      errorCode: 'refresh_selection_resync_failed',
      error: 'refresh_selection_resync_failed',
      appliedVia: 'direct_live_hot_auth',
      activeAccountId: 'acct_live',
      recovery: 'restart_resume',
      verification: {
        status: 'verified',
        activeAccountId: 'acct_live',
        proofStrength: 'exact',
      },
    }));

    await expect(adapter.hotApply({
      target: { agentId: 'codex' },
      selection: {
        record: buildConnectedServiceCredentialRecord({
          now: 1_000,
          serviceId: 'openai-codex',
          profileId: 'work',
          kind: 'oauth',
          expiresAt: 2_000,
          oauth: {
            accessToken: 'access',
            refreshToken: 'refresh',
            idToken: 'id',
            scope: null,
            tokenType: null,
            providerAccountId: 'acct_live',
            providerEmail: 'codex-user@example.test',
          },
        }),
        applyConnectedServiceAuthGeneration,
        applyReason: 'same_provider_account_exhausted',
      },
    })).resolves.toEqual({
      applied: false,
      appliedVia: 'direct_live_hot_auth',
      activeAccountId: 'acct_live',
      partialState: 'runtime_auth_applied',
      reason: 'refresh_selection_resync_failed',
      error: 'refresh_selection_resync_failed',
      verification: {
        status: 'verified',
        activeAccountId: 'acct_live',
        proofStrength: 'exact',
      },
    });
  });

  it('does not offer restart recovery when direct live runtime apply is unavailable', async () => {
    const adapter = createCodexConnectedServiceRuntimeAuthAdapter();

    await expect(adapter.hotApply({
      target: { agentId: 'codex' },
      selection: {
        record: buildConnectedServiceCredentialRecord({
          now: 1_000,
          serviceId: 'openai-codex',
          profileId: 'work',
          kind: 'oauth',
          expiresAt: 2_000,
          oauth: {
            accessToken: 'access',
            refreshToken: 'refresh',
            idToken: 'id',
            scope: null,
            tokenType: null,
            providerAccountId: 'acct',
            providerEmail: 'codex-user@example.test',
          },
        }),
      },
    })).resolves.toEqual({
      applied: false,
      reason: 'direct_live_hot_auth_unsupported',
    });
  });

});
