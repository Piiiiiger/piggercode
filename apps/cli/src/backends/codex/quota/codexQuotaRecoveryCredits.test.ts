import { describe, expect, it } from 'vitest';

import { mapCodexRateLimitResetCreditsToQuotaRecoveryCredits } from './codexQuotaRecoveryCredits';

describe('mapCodexRateLimitResetCreditsToQuotaRecoveryCredits', () => {
  it('maps a reset-credit summary without details', () => {
    expect(mapCodexRateLimitResetCreditsToQuotaRecoveryCredits({ available_count: 1 })).toEqual({
      kind: 'usage_limit_resets',
      availableCount: 1,
      totalCount: 1,
      source: 'provider_api',
      confidence: 'derived',
      credits: [],
    });
  });

  it('maps a reset-credit collection with expiry and redemption state, leaving out profile data', () => {
    const recoveryCredits = mapCodexRateLimitResetCreditsToQuotaRecoveryCredits({
      available_count: 1,
      credits: [
        {
          id: 'credit-1',
          reset_type: 'codex_rate_limits',
          status: 'available',
          granted_at: '2026-06-12T01:51:02.745763Z',
          expires_at: '2026-07-12T01:51:02.745763Z',
          redeem_started_at: null,
          redeemed_at: null,
          title: 'One free rate limit reset',
          description: 'Granted by the provider',
          profile_user_id: 'redacted-user-id',
          profile_image_url: 'https://example.test/profile.png',
        },
      ],
    });

    expect(recoveryCredits).toEqual({
      kind: 'usage_limit_resets',
      availableCount: 1,
      totalCount: 1,
      nextExpiresAtMs: Date.parse('2026-07-12T01:51:02.745Z'),
      source: 'provider_api',
      confidence: 'exact',
      credits: [
        {
          providerCreditId: 'credit-1',
          kind: 'rate_limit_reset',
          status: 'available',
          providerResetType: 'codex_rate_limits',
          title: 'One free rate limit reset',
          description: 'Granted by the provider',
          grantedAtMs: Date.parse('2026-06-12T01:51:02.745Z'),
          expiresAtMs: Date.parse('2026-07-12T01:51:02.745Z'),
          redeemStartedAtMs: null,
          redeemedAtMs: null,
        },
      ],
    });
  });
});
