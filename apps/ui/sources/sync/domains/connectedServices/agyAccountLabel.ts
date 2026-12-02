import { connectedServiceProfileSettingsKey } from '@piggercode/protocol';

import { t } from '@/text';

function normalizeToken(value: string | null | undefined): string {
    return typeof value === 'string' ? value.trim() : '';
}

export function agyAccountLabelKey(params: Readonly<{
    machineId: string;
    accountId: string;
    accountEntry?: string | null;
}>): string {
    const machineId = normalizeToken(params.machineId);
    const identity = normalizeToken(params.accountEntry) || normalizeToken(params.accountId);
    return connectedServiceProfileSettingsKey({
        serviceId: 'agy',
        profileId: `${machineId}:${identity}`,
    });
}

export function resolveAgyAccountRemark(params: Readonly<{
    labelsByKey: Readonly<Record<string, string | undefined>> | null | undefined;
    machineId: string | null | undefined;
    accountId: string;
    accountEntry?: string | null;
}>): string | null {
    const machineId = normalizeToken(params.machineId);
    const accountId = normalizeToken(params.accountId);
    if (!params.labelsByKey || !machineId || !accountId) return null;
    // When `accountEntry` is present, read strictly from the instance-bound key so a replacement login placed into
    // the same slot folder (`a`, `b`, …) never inherits an earlier login's remark.
    const key = agyAccountLabelKey({
        machineId,
        accountId,
        accountEntry: params.accountEntry,
    });
    const raw = params.labelsByKey[key];
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    return trimmed ? trimmed : null;
}

export function setAgyAccountRemarkInRecord(params: Readonly<{
    labelsByKey: Readonly<Record<string, string | undefined>> | null | undefined;
    machineId: string;
    accountId: string;
    accountEntry?: string | null;
    label: string | null;
}>): Record<string, string> {
    const next: Record<string, string> = {};
    for (const [key, value] of Object.entries(params.labelsByKey ?? {})) {
        if (typeof value === 'string') {
            next[key] = value;
        }
    }
    const machineId = normalizeToken(params.machineId);
    const accountId = normalizeToken(params.accountId);
    if (!machineId || !accountId) return next;

    const slotKey = agyAccountLabelKey({ machineId, accountId });
    const targetKey = agyAccountLabelKey({
        machineId,
        accountId,
        accountEntry: params.accountEntry,
    });
    delete next[slotKey];
    delete next[targetKey];

    const trimmed = normalizeToken(params.label);
    if (trimmed) {
        next[targetKey] = trimmed;
    }
    return next;
}

/** How a Gemini (agy) login is named in the app: user remark when set, else its email, else the generic Google account label. */
export function agyAccountLabel(account: Readonly<{
    accountId: string;
    email?: string | null;
    label?: string | null;
}>): string {
    const label = normalizeToken(account.label);
    if (label) return label;
    const email = normalizeToken(account.email);
    if (email) return email;
    return t('connectedServices.agyUsage.unknownAccount');
}
