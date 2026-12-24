import { t } from '@/text';

/**
 * How long ago a timestamp is, as short as the app's language says it (`1m`, `2h`, `3d`; 「4 分」, 「1 小时」).
 * Empty for invalid or future timestamps.
 */
export function formatShortRelativeTime(timestamp: number): string {
    return formatShortRelativeTimeAt(timestamp, Date.now());
}

export function formatShortRelativeTimeAt(timestamp: number, nowMs: number): string {
    const diff = nowMs - timestamp;
    if (diff < 0 || !Number.isFinite(diff)) return '';

    const seconds = Math.floor(diff / 1000);
    if (seconds < 60) return t('time.nowShort');

    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return t('time.minutesShort', { count: minutes });

    const hours = Math.floor(minutes / 60);
    if (hours < 24) return t('time.hoursShort', { count: hours });

    const days = Math.floor(hours / 24);
    if (days < 7) return t('time.daysShort', { count: days });

    const weeks = Math.floor(days / 7);
    if (weeks < 5) return t('time.weeksShort', { count: weeks });

    const months = Math.floor(days / 30);
    if (months < 12) return t('time.monthsShort', { count: months });

    const years = Math.floor(days / 365);
    return t('time.yearsShort', { count: years });
}
