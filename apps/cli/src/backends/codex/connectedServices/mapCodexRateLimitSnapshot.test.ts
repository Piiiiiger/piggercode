import { describe, expect, it } from 'vitest';

import { mapCodexRateLimitPayloadToQuotaMeters } from './mapCodexRateLimitSnapshot';

describe('mapCodexRateLimitPayloadToQuotaMeters', () => {
  it('maps Codex app-server rate-limit snapshots into connected-service quota meters', () => {
    const meters = mapCodexRateLimitPayloadToQuotaMeters({
      plan_type: 'plus',
      account: { email: 'alice@example.com' },
      primary: {
        used_percent: 87.5,
        resets_at: '2026-05-17T16:00:00.000Z',
      },
      secondary: {
        used_percent: 42,
        resets_at: 1_768_010_000_000,
      },
    }, 1_768_000_000_000);

    expect(meters).toMatchObject([
      {
        meterId: 'primary',
        label: 'Primary',
        utilizationPct: 87.5,
        resetsAt: Date.parse('2026-05-17T16:00:00.000Z'),
      },
      {
        meterId: 'secondary',
        label: 'Secondary',
        utilizationPct: 42,
        resetsAt: 1_768_010_000_000,
      },
    ]);
  });

  it('unwraps official app-server rateLimits response and notification envelopes', () => {
    for (const rawSnapshot of [
      {
        rateLimits: {
          planType: 'pro',
          primary: { usedPercent: 100, resetsAt: 1_768_010_000 },
        },
        rateLimitsByLimitId: null,
      },
      {
        rateLimits: {
          planType: 'pro',
          primary: { usedPercent: 100, resetsAt: 1_768_010_000 },
        },
      },
    ]) {
      const meters = mapCodexRateLimitPayloadToQuotaMeters(rawSnapshot, 1_768_000_000_000);

      expect(meters).toMatchObject([{
        meterId: 'primary',
        utilizationPct: 100,
        resetsAt: 1_768_010_000_000,
      }]);
    }
  });

  it('preserves every app-server allowance identity from rateLimitsByLimitId', () => {
    const meters = mapCodexRateLimitPayloadToQuotaMeters({
      rateLimits: { limitId: 'standard', primary: { usedPercent: 20 } },
      rateLimitsByLimitId: {
        standard: { limitId: 'standard', primary: { usedPercent: 20 } },
        spark: { limitId: 'spark', limitName: 'Spark', modelId: 'gpt-5-spark', primary: { usedPercent: 75 } },
      },
    }, 1_768_000_000_000);

    expect(meters).toEqual(expect.arrayContaining([
      expect.objectContaining({ meterId: 'standard:primary', providerLimitId: 'standard', utilizationPct: 20 }),
      expect.objectContaining({ meterId: 'spark:primary', providerLimitId: 'spark', modelId: 'gpt-5-spark', utilizationPct: 75 }),
    ]));
    expect(meters.filter((meter) => meter.providerLimitId === 'standard')).toHaveLength(1);
  });

  it('preserves allowance metadata nested inside an additional rate_limit entry', () => {
    const meters = mapCodexRateLimitPayloadToQuotaMeters({
      additional_rate_limits: [{
        rate_limit: {
          limit_id: 'codex_bengalfox',
          limit_name: 'GPT-5.3-Codex-Spark',
          model_id: 'gpt-5.3-codex-spark',
          primary_window: { used_percent: 25 },
          secondary_window: { used_percent: 40 },
        },
      }],
    }, 1_768_000_000_000);

    expect(meters).toEqual([
      expect.objectContaining({
        meterId: 'codex_bengalfox:primary',
        providerLimitId: 'codex_bengalfox',
        label: 'GPT-5.3-Codex-Spark · Primary',
        modelId: 'gpt-5.3-codex-spark',
      }),
      expect.objectContaining({
        meterId: 'codex_bengalfox:secondary',
        providerLimitId: 'codex_bengalfox',
        label: 'GPT-5.3-Codex-Spark · Secondary',
        modelId: 'gpt-5.3-codex-spark',
      }),
    ]);
  });

  it('converts relative resets_in_seconds to absolute reset timestamps at mapping time (RD-QUO-1)', () => {
    const fetchedAt = 1_768_000_000_000;
    const meters = mapCodexRateLimitPayloadToQuotaMeters({
      plan_type: 'pro',
      primary: {
        used_percent: 100,
        window_minutes: 300,
        resets_in_seconds: 1_800,
      },
      secondary: {
        used_percent: 40,
        resetsInSeconds: 86_400,
      },
    }, fetchedAt);

    expect(meters).toMatchObject([
      {
        meterId: 'primary',
        utilizationPct: 100,
        windowDurationMs: 300 * 60_000,
        resetAtMs: fetchedAt + 1_800_000,
        resetsAt: fetchedAt + 1_800_000,
      },
      {
        meterId: 'secondary',
        utilizationPct: 40,
        resetAtMs: fetchedAt + 86_400_000,
        resetsAt: fetchedAt + 86_400_000,
      },
    ]);
  });

  it('prefers absolute reset fields over relative resets_in_seconds when both are present', () => {
    const meters = mapCodexRateLimitPayloadToQuotaMeters({
      primary: {
        used_percent: 50,
        resets_at: '2026-05-17T16:00:00.000Z',
        resets_in_seconds: 60,
      },
    }, 1_768_000_000_000);

    expect(meters[0]).toMatchObject({
      resetsAt: Date.parse('2026-05-17T16:00:00.000Z'),
    });
  });

  it('maps app-server primary and secondary window snapshots as separate meters', () => {
    const meters = mapCodexRateLimitPayloadToQuotaMeters({
      rate_limits: {
        plan_type: 'team',
        primary_window: {
          used_percent: 99,
          resets_at: '2026-05-17T18:00:00.000Z',
        },
        secondary_window: {
          used_percent: 15,
          resets_at: '2026-05-18T18:00:00.000Z',
        },
      },
    }, 1_768_000_000_000);

    expect(meters).toMatchObject([
      {
        meterId: 'primary',
        label: 'Primary',
        remainingPct: 1,
        resetAtMs: Date.parse('2026-05-17T18:00:00.000Z'),
        providerLimitId: 'primary',
        scope: 'primary',
        utilizationPct: 99,
        resetsAt: Date.parse('2026-05-17T18:00:00.000Z'),
      },
      {
        meterId: 'secondary',
        label: 'Secondary',
        remainingPct: 85,
        resetAtMs: Date.parse('2026-05-18T18:00:00.000Z'),
        providerLimitId: 'secondary',
        scope: 'secondary',
        utilizationPct: 15,
        resetsAt: Date.parse('2026-05-18T18:00:00.000Z'),
      },
    ]);
  });

  it('maps the windows of a ChatGPT usage answer', () => {
    const meters = mapCodexRateLimitPayloadToQuotaMeters({
      plan_type: 'pro',
      email: 'codex-user@example.test',
      rate_limit: {
        primary_window: {
          used_percent: 100,
          reset_at: '2026-06-17T12:00:00.000Z',
        },
        secondary_window: {
          used_percent: 40,
          reset_at: '2026-06-24T12:00:00.000Z',
        },
      },
    }, 1_768_000_000_000);

    expect(meters).toMatchObject([
      {
        meterId: 'primary',
        utilizationPct: 100,
        resetsAt: Date.parse('2026-06-17T12:00:00.000Z'),
      },
      {
        meterId: 'secondary',
        utilizationPct: 40,
        resetsAt: Date.parse('2026-06-24T12:00:00.000Z'),
      },
    ]);
  });
});
