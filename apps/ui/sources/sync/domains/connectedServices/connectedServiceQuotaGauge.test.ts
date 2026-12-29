import { describe, expect, it } from 'vitest';
import type {
    ConnectedServiceQuotaMeterV1,
} from '@piggercode/protocol';

import {
    type ConnectedServiceQuotaGaugeLabelFormatter,
    buildConnectedServiceQuotaGaugeMeterRows,
} from './connectedServiceQuotaGauge';

function meter(
    patch: Partial<ConnectedServiceQuotaMeterV1> & Pick<ConnectedServiceQuotaMeterV1, 'meterId' | 'label'>,
): ConnectedServiceQuotaMeterV1 {
    return {
        used: null,
        limit: null,
        unit: 'count',
        utilizationPct: null,
        resetsAt: null,
        status: 'ok',
        details: {},
        ...patch,
    };
}

const formatter: ConnectedServiceQuotaGaugeLabelFormatter = {
    unavailable: () => 'Unavailable',
    remaining: ({ percent }) => `${percent} left`,
    remainingWithReset: ({ percent, reset }) => `${percent} left · resets in ${reset}`,
    used: ({ used, limit }) => `${used}/${limit} used`,
    durationNow: () => 'now',
    durationOutdated: () => 'outdated',
    durationDaysHours: ({ days, hours }) => `${days}d ${hours}h`,
    durationHoursMinutes: ({ hours, minutes }) => `${hours}h ${minutes}m`,
    durationHours: ({ hours }) => `${hours}h`,
    durationMinutes: ({ minutes }) => `${minutes}m`,
};

describe('buildConnectedServiceQuotaGaugeMeterRows', () => {
    it('hides empty placeholders while retaining measured, reset-only, and pinned windows', () => {
        const meters = [
            meter({ meterId: 'full', label: 'Full', utilizationPct: 0 }),
            meter({ meterId: 'empty', label: 'Empty', utilizationPct: 100 }),
            meter({ meterId: 'placeholder', label: 'Placeholder', status: 'unavailable' }),
            meter({ meterId: 'reset', label: 'Reset', status: 'unavailable', resetsAt: 62_000 }),
            meter({ meterId: 'expired', label: 'Expired', status: 'unavailable', resetsAt: 1_000 }),
            meter({ meterId: 'pinned', label: 'Pinned', status: 'unavailable' }),
        ];
        const displayFormatter = formatter;
        const rows = buildConnectedServiceQuotaGaugeMeterRows(meters, 2_000, displayFormatter, ['pinned']);
        expect(rows.map((row) => row.meterId)).toEqual(['full', 'empty', 'reset', 'pinned']);
        expect(rows.map((row) => row.remainingPct)).toEqual([100, 0, null, null]);
        expect(rows.find((row) => row.meterId === 'pinned')?.detailRightLabel).toBe('Unavailable');
        expect(rows.find((row) => row.meterId === 'reset')?.resetLabel).toBe('1m');
        expect(buildConnectedServiceQuotaGaugeMeterRows([meters[2]!], 2_000, displayFormatter)).toEqual([]);
        expect(buildConnectedServiceQuotaGaugeMeterRows([
            meter({ meterId: 'counts', label: 'Counts', used: 0, limit: 0 }),
        ], 2_000, displayFormatter)).toMatchObject([{ meterId: 'counts', usedLimitLabel: '0/0 used' }]);
    });
    it('shows unavailable provider meters neutrally even when the provider reports zero remaining', () => {
        const disabled = meter({ meterId: 'disabled', label: 'Disabled', status: 'unavailable',
            remainingPct: 0, utilizationPct: 100, used: 100, limit: 100, resetsAt: 62_000 });
        expect(buildConnectedServiceQuotaGaugeMeterRows([disabled], 2_000, formatter)).toMatchObject([
            { remainingPct: null, usedPct: null, usedLimitLabel: null, usedLimitSemantics: null,
                resetLabel: '1m', tone: 'neutral' },
        ]);
        expect(buildConnectedServiceQuotaGaugeMeterRows([{ ...disabled, resetsAt: null }], 2_000, formatter, ['disabled']))
            .toMatchObject([{ remainingPct: null, usedPct: null, detailRightLabel: 'Unavailable', tone: 'neutral' }]);
    });
    it('keeps unmeasured reported windows in details even when no composer ring can be ranked', () => {
        const unknown = meter({ meterId: 'reached', label: 'Reached', status: 'unavailable', resetsAt: 62_000, details: { limitCategory: 'usage_limit' } });
        expect(buildConnectedServiceQuotaGaugeMeterRows([unknown], 2_000, formatter)).toMatchObject([
            { meterId: 'reached', remainingPct: null, usedPct: null, resetLabel: '1m' },
        ]);
    });

    it("names the providers' English usage windows in the reader's language, keeping any qualifier", () => {
        const localized: ConnectedServiceQuotaGaugeLabelFormatter = {
            ...formatter,
            windowLabel: (window) => (window.kind === 'session' ? `${window.hours} 小时` : window.kind === 'daily' ? '每天' : '每周'),
        };
        const meters = [
            meter({ meterId: 'session', label: 'Session', utilizationPct: 10 }),
            meter({ meterId: 'primary', label: 'Session', windowDurationMs: 3_600_000, utilizationPct: 10 }),
            meter({ meterId: 'weekly', label: 'Weekly', windowDurationMs: 604_800_000, utilizationPct: 10 }),
            meter({ meterId: 'five_hour', label: '5-hour', utilizationPct: 10 }),
            meter({ meterId: 'three_hour', label: '3-hour', utilizationPct: 10 }),
            meter({ meterId: 'seven_day_opus', label: 'Weekly (Opus)', utilizationPct: 10 }),
            meter({ meterId: 'credits', label: 'Monthly credits', utilizationPct: 10 }),
        ];

        expect(buildConnectedServiceQuotaGaugeMeterRows(meters, 2_000, localized).map((row) => row.label))
            .toEqual(['5 小时', '1 小时', '每周', '5 小时', '3 小时', '每周 (Opus)', 'Monthly credits']);
        expect(buildConnectedServiceQuotaGaugeMeterRows(meters, 2_000, formatter).map((row) => row.label))
            .toEqual(['Session', 'Session', 'Weekly', '5-hour', '3-hour', 'Weekly (Opus)', 'Monthly credits']);
    });
});
