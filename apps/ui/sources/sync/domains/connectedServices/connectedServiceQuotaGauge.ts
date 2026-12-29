import {
    localizeConnectedServiceQuotaMeterLabel,
    readConnectedServiceLimitCategoryV1,
    type ConnectedServiceQuotaMeterV1,
    type ConnectedServiceQuotaWindowNamer,
} from '@piggercode/protocol';

import type { MeterTone } from '@/components/ui/lists/MeterBar';

import { deriveQuotaMeterValues, deriveQuotaUtilizationPct } from './deriveQuotaUtilizationPct';
import { formatResetCountdown, isResetCountdownOutdated } from './formatResetCountdown';
import { resolveQuotaTone } from './resolveQuotaTone';

export type ConnectedServiceQuotaGaugeTone = 'neutral' | 'warning' | 'critical';

export type ConnectedServiceQuotaGaugeMeterRow = Readonly<{
    meterId: string;
    label: string;
    remainingPct: number | null;
    usedPct: number | null;
    detailRightSemantics: 'remaining';
    detailRightLabel: string;
    usedLimitSemantics: 'used' | null;
    usedLimitLabel: string | null;
    resetLabel: string | null;
    tone: ConnectedServiceQuotaGaugeTone;
}>;

export type ConnectedServiceQuotaGaugeLabelFormatter = Readonly<{
    unavailable: () => string;
    remaining: (params: Readonly<{ percent: string }>) => string;
    remainingWithReset: (params: Readonly<{ percent: string; reset: string }>) => string;
    used: (params: Readonly<{ used: string; limit: string }>) => string;
    durationNow: () => string;
    durationOutdated: () => string;
    durationDaysHours: (params: Readonly<{ days: number; hours: number }>) => string;
    durationHoursMinutes: (params: Readonly<{ hours: number; minutes: number }>) => string;
    durationHours: (params: Readonly<{ hours: number }>) => string;
    durationMinutes: (params: Readonly<{ minutes: number }>) => string;
    /**
     * The name of a usage window in the reader's language. Providers name their windows in English
     * ("Session", "5-hour", "Weekly (Opus)"); without this the rows keep those names.
     */
    windowLabel?: ConnectedServiceQuotaWindowNamer;
}>;

function readRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null;
}

function readMetadataString(meter: ConnectedServiceQuotaMeterV1, key: string): string | null {
    const topLevel = readRecord(meter)?.[key];
    if (typeof topLevel === 'string') return topLevel;
    const details = readRecord(meter.details);
    const detailValue = details?.[key];
    return typeof detailValue === 'string' ? detailValue : null;
}

function readPublicLimitCategory(meter: ConnectedServiceQuotaMeterV1): ReturnType<typeof readConnectedServiceLimitCategoryV1> {
    return readConnectedServiceLimitCategoryV1(
        readMetadataString(meter, 'limitCategory')
        ?? readMetadataString(meter, 'category')
        ?? readMetadataString(meter, 'stateFamily'),
    );
}

export function isConnectedServiceQuotaMeterPercentRankable(meter: ConnectedServiceQuotaMeterV1): boolean {
    if (meter.status === 'unavailable') return false;

    const category = readPublicLimitCategory(meter);
    if (category && !['usage_limit', 'rate_limit'].includes(category)) {
        return false;
    }

    const confidence = readMetadataString(meter, 'confidence')
        ?? readMetadataString(meter, 'evidenceConfidence')
        ?? readMetadataString(meter, 'sourceConfidence');
    if (confidence && !['exact', 'derived', 'estimated', 'high', 'medium', 'reliable', 'confirmed'].includes(confidence)) {
        return false;
    }

    const reliability = readMetadataString(meter, 'reliability');
    if (reliability && !['reliable', 'confirmed'].includes(reliability)) {
        return false;
    }

    return deriveQuotaUtilizationPct(meter) !== null;
}

type ConnectedServiceQuotaComparableFamily = Readonly<{
    key: string;
    category: 'usage_limit' | 'rate_limit';
}>;

function resolveComparableFamily(meter: ConnectedServiceQuotaMeterV1): ConnectedServiceQuotaComparableFamily | null {
    const categoryRaw = readPublicLimitCategory(meter) ?? 'usage_limit';
    if (categoryRaw !== 'usage_limit' && categoryRaw !== 'rate_limit') return null;

    const unit = typeof meter.unit === 'string' && meter.unit.trim().length > 0 ? meter.unit.trim() : 'unknown';
    const familyId = readMetadataString(meter, 'quotaFamily')
        ?? readMetadataString(meter, 'limitFamily')
        ?? readMetadataString(meter, 'family')
        ?? readMetadataString(meter, 'providerLimitFamily')
        ?? '';
    return {
        category: categoryRaw,
        key: `${categoryRaw}:${unit}:${familyId}`,
    };
}

export function selectComparableConnectedServiceQuotaMeters(
    meters: ReadonlyArray<ConnectedServiceQuotaMeterV1>,
): ConnectedServiceQuotaMeterV1[] {
    const rankable = meters.filter(isConnectedServiceQuotaMeterPercentRankable);
    const groups = new Map<string, {
        category: 'usage_limit' | 'rate_limit';
        firstIndex: number;
        meters: ConnectedServiceQuotaMeterV1[];
    }>();

    rankable.forEach((meter, index) => {
        const family = resolveComparableFamily(meter);
        if (!family) return;
        const existing = groups.get(family.key);
        if (existing) {
            existing.meters.push(meter);
        } else {
            groups.set(family.key, {
                category: family.category,
                firstIndex: index,
                meters: [meter],
            });
        }
    });

    const orderedGroups = Array.from(groups.values()).sort((a, b) => {
        if (a.category !== b.category) return a.category === 'usage_limit' ? -1 : 1;
        if (a.meters.length !== b.meters.length) return b.meters.length - a.meters.length;
        return a.firstIndex - b.firstIndex;
    });
    return orderedGroups[0]?.meters ?? [];
}

function formatNumber(value: number): string {
    return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(1)));
}

/**
 * Map the canonical `MeterTone` (owned by `resolveQuotaTone`) onto the gauge's
 * legacy tone vocabulary: danger ⇒ critical; warning ⇒ warning; success/neutral
 * ⇒ the gauge's healthy `neutral`. (`resolveQuotaTone` only emits the grey
 * `neutral` for the null/no-data case, which the gauge never feeds here.)
 */
function mapMeterToneToGaugeTone(tone: MeterTone): ConnectedServiceQuotaGaugeTone {
    if (tone === 'danger') return 'critical';
    if (tone === 'warning') return 'warning';
    return 'neutral';
}

function resolveTone(remainingPct: number | null): ConnectedServiceQuotaGaugeTone {
    return mapMeterToneToGaugeTone(resolveQuotaTone(remainingPct));
}

function buildMeterRow(
    meter: ConnectedServiceQuotaMeterV1,
    nowMs: number,
    formatter: ConnectedServiceQuotaGaugeLabelFormatter,
): ConnectedServiceQuotaGaugeMeterRow {
    const { usedPct, remainingPct, used, limit } = deriveQuotaMeterValues(meter);
    const remainingLabel = remainingPct === null ? '—' : `${Math.round(remainingPct)}%`;
    // An elapsed reset boundary means the snapshot predates its own reset — fall back to the plain
    // remaining label instead of composing the nonsense phrase "resets in outdated".
    const resetLabel = isResetCountdownOutdated(nowMs, meter.resetAtMs ?? meter.resetsAt)
        ? null
        : formatResetCountdown(nowMs, meter.resetAtMs ?? meter.resetsAt, formatter);
    return {
        meterId: meter.meterId,
        label: formatter.windowLabel ? localizeConnectedServiceQuotaMeterLabel(meter, formatter.windowLabel) : meter.label,
        remainingPct,
        usedPct,
        detailRightSemantics: 'remaining',
        detailRightLabel: remainingPct === null && resetLabel === null
            ? formatter.unavailable()
            : resetLabel
            ? formatter.remainingWithReset({ percent: remainingLabel, reset: resetLabel })
            : formatter.remaining({ percent: remainingLabel }),
        usedLimitSemantics: typeof used === 'number' && typeof limit === 'number'
            ? 'used'
            : null,
        usedLimitLabel: typeof used === 'number' && typeof limit === 'number'
            ? formatter.used({ used: formatNumber(used), limit: formatNumber(limit) })
            : null,
        resetLabel,
        tone: resolveTone(remainingPct),
    };
}

export function buildConnectedServiceQuotaGaugeMeterRows(
    meters: readonly ConnectedServiceQuotaMeterV1[],
    nowMs: number,
    formatter: ConnectedServiceQuotaGaugeLabelFormatter,
    pinnedMeterIds: readonly string[] = [],
): ConnectedServiceQuotaGaugeMeterRow[] {
    const rows: ConnectedServiceQuotaGaugeMeterRow[] = [];
    for (const meter of meters) {
        const category = readPublicLimitCategory(meter);
        if ((category && !['usage_limit', 'rate_limit'].includes(category))
            || rows.some((row) => row.meterId === meter.meterId)) continue;
        const row = buildMeterRow(meter, nowMs, formatter);
        // Provider adapters may emit empty placeholders for known windows. Keep
        // useful facts and user-pinned windows, without changing the snapshot.
        if (row.remainingPct !== null || row.usedLimitLabel !== null || row.resetLabel !== null
            || pinnedMeterIds.includes(row.meterId)) rows.push(row);
    }
    return rows;
}
