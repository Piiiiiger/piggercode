import {
    AgyAccountPrioritySchema,
    isConnectedServiceSubscriptionLogin,
    type AgyAccountUsageV1,
    type ConnectedServiceId,
} from '@piggercode/protocol';

import { resolveAgentIdFromConnectedServiceId } from '@/agents/registry/registryCore';
import type { AgyMachineUsage } from '@/hooks/server/connectedServices/useAgyAccountUsage';
import { resolveAgyAccountRemark } from '@/sync/domains/connectedServices/agyAccountLabel';
import {
    readConnectedAccountIdentity,
    resolveConnectedServiceProfileLabel,
    resolveConnectedServiceProfilePriority,
} from '@/sync/domains/connectedServices/connectedServiceProfilePreferences';
import { deriveAccountHealth, type AccountHealth } from '@/sync/domains/connectedServices/deriveAccountHealth';
import { resolveConnectedServiceCredentialHealthStatus } from '@/sync/domains/connectedServices/resolveConnectedServiceCredentialHealthStatus';

import { resolveConnectedServiceProfileIdentityDisplay } from '../model/resolveConnectedServiceIdentityDisplay';

export type AccountsTabId = 'all' | 'codex' | 'claude' | 'agy' | 'other';
type AccountTab = Exclude<AccountsTabId, 'all'>;

const TAB_ORDER: readonly AccountTab[] = ['codex', 'claude', 'agy', 'other'];
const HEALTH_RANK: Readonly<Record<AccountHealth, number>> = { error: 0, attention: 1, healthy: 2 };

const GRID_MIN_ITEM_WIDTH_PX = 280;
const GRID_MAX_COLUMNS = 3;
export const ACCOUNT_GRID_GAP_PX = 12;

type AccountEntryBase = Readonly<{
    key: string;
    tab: AccountTab;
    title: string;
    health: AccountHealth;
    searchText: string;
    /** Larger integers come first; 0 is the default. */
    priority: number;
    /** Where the account's owner listed it; agy lists the real home's login first. */
    order: number;
}>;

export type ConnectedAccountEntry = AccountEntryBase & Readonly<{
    kind: 'connected';
    serviceId: ConnectedServiceId;
    profileId: string;
    customLabel: string | null;
    identityLabel: string | null;
    rawStatus: unknown;
    /** How it signed in: a browser sign-in can be done again from the card; a pasted key or token cannot. */
    credentialKind: 'oauth' | 'token' | null;
    /** A subscription login with limits to read; an API key has none. */
    showsUsage: boolean;
}>;

export type AgyAccountEntry = AccountEntryBase & Readonly<{
    kind: 'agy';
    machine: AgyMachineUsage;
    account: AgyAccountUsageV1;
    customLabel: string | null;
    identityLabel: string | null;
}>;

export type AccountEntry = ConnectedAccountEntry | AgyAccountEntry;

function tabForService(serviceId: ConnectedServiceId): AccountTab {
    const agentId = resolveAgentIdFromConnectedServiceId(serviceId);
    return agentId === 'codex' || agentId === 'claude' ? agentId : 'other';
}

function searchTextOf(parts: ReadonlyArray<string | null | undefined>): string {
    return parts.filter(Boolean).join(' ').toLowerCase();
}

/** The relay's accounts, one entry per login. */
export function buildConnectedAccountEntries(params: Readonly<{
    services: ReadonlyArray<Readonly<{
        serviceId: ConnectedServiceId;
        profiles: ReadonlyArray<Readonly<{
            profileId: string;
            status?: unknown;
            providerEmail?: unknown;
            providerAccountId?: unknown;
            kind?: unknown;
        }>>;
    }>>;
    labelsByKey: Parameters<typeof resolveConnectedServiceProfileLabel>[0]['labelsByKey'];
    prioritiesByKey?: Readonly<Record<string, number | undefined>>;
    usageEnabled: boolean;
    serviceLabel: (serviceId: ConnectedServiceId) => string;
}>): readonly ConnectedAccountEntry[] {
    return params.services.flatMap((service) => service.profiles
        .filter((profile) => profile.profileId.trim().length > 0)
        .map((profile, order): ConnectedAccountEntry => {
            const customLabel = resolveConnectedServiceProfileLabel({
                labelsByKey: params.labelsByKey,
                serviceId: service.serviceId,
                profileId: profile.profileId,
            });
            const accountIdentity = readConnectedAccountIdentity(service.serviceId, profile);
            const identity = resolveConnectedServiceProfileIdentityDisplay({
                profileId: profile.profileId,
                label: customLabel,
                providerEmail: accountIdentity,
            });
            const identityLabel = customLabel && accountIdentity && accountIdentity !== customLabel
                ? accountIdentity
                : null;
            return {
                kind: 'connected',
                key: `${service.serviceId}:${profile.profileId}`,
                tab: tabForService(service.serviceId),
                serviceId: service.serviceId,
                profileId: profile.profileId,
                title: identity.primaryLabel,
                customLabel,
                identityLabel,
                rawStatus: profile.status,
                credentialKind: profile.kind === 'oauth' || profile.kind === 'token' ? profile.kind : null,
                health: deriveAccountHealth({
                    status: resolveConnectedServiceCredentialHealthStatus(profile.status),
                    capacityPct: null,
                }),
                showsUsage: params.usageEnabled && isConnectedServiceSubscriptionLogin(service.serviceId),
                priority: resolveConnectedServiceProfilePriority({
                    prioritiesByKey: params.prioritiesByKey,
                    serviceId: service.serviceId,
                    profileId: profile.profileId,
                }),
                order,
                searchText: searchTextOf([
                    identity.primaryLabel,
                    identity.secondaryLabel,
                    params.serviceLabel(service.serviceId),
                ]),
            };
        }));
}

/** Each machine's Gemini logins, as the machine lists them: its real home's login first. */
export function buildAgyAccountEntries(params: Readonly<{
    agyMachines: readonly AgyMachineUsage[];
    labelsByKey?: Parameters<typeof resolveAgyAccountRemark>[0]['labelsByKey'];
    agyAccountTitle: (account: AgyAccountUsageV1, customLabel: string | null) => string;
    agyServiceLabel: string;
}>): readonly AgyAccountEntry[] {
    return params.agyMachines
        .flatMap((machine) => machine.accounts.map((account) => ({ machine, account })))
        .map(({ machine, account }, order): AgyAccountEntry => {
            const customLabel = resolveAgyAccountRemark({
                labelsByKey: params.labelsByKey,
                machineId: machine.machineId,
                accountId: account.accountId,
                accountEntry: account.accountEntry,
            });
            const title = params.agyAccountTitle(account, customLabel);
            const email = typeof account.email === 'string' ? account.email.trim() : '';
            const identityLabel = customLabel && email && email !== customLabel ? email : null;
            return {
                kind: 'agy',
                key: `agy:${machine.machineId}:${account.accountId}`,
                tab: 'agy',
                machine,
                account,
                title,
                customLabel,
                identityLabel,
                health: 'healthy',
                searchText: searchTextOf([title, customLabel, account.email, machine.machineName, params.agyServiceLabel]),
                priority: account.priority ?? 0,
                order,
            };
        });
}

/**
 * Every account on the page: what needs attention first, then by service, then by priority, then as listed, then by name.
 * Entries keep their identity, so a card whose account did not change need not draw again.
 */
export function orderAccountEntries(
    connected: readonly ConnectedAccountEntry[],
    agy: readonly AgyAccountEntry[],
): readonly AccountEntry[] {
    return [...connected, ...agy].sort((a, b) => (
        HEALTH_RANK[a.health] - HEALTH_RANK[b.health]
        || TAB_ORDER.indexOf(a.tab) - TAB_ORDER.indexOf(b.tab)
        || b.priority - a.priority
        || a.order - b.order
        || a.title.localeCompare(b.title)
    ));
}

export function countAccountsByTab(entries: readonly AccountEntry[]): Readonly<Record<AccountsTabId, number>> {
    const counts: Record<AccountsTabId, number> = { all: entries.length, codex: 0, claude: 0, agy: 0, other: 0 };
    for (const entry of entries) counts[entry.tab] += 1;
    return counts;
}

/** Codex and Claude can always take an account; the others appear once they hold one. */
export function resolveVisibleAccountTabs(counts: Readonly<Record<AccountsTabId, number>>): readonly AccountsTabId[] {
    return [
        'all',
        'codex',
        'claude',
        ...(counts.agy > 0 ? ['agy' as const] : []),
        ...(counts.other > 0 ? ['other' as const] : []),
    ];
}

export function filterAccountEntries(
    entries: readonly AccountEntry[],
    tab: AccountsTabId,
    query: string,
): readonly AccountEntry[] {
    const needle = query.trim().toLowerCase();
    return entries.filter((entry) => (
        (tab === 'all' || entry.tab === tab) && (!needle || entry.searchText.includes(needle))
    ));
}

export type AccountSection = Readonly<{
    /** The agent the section lists; null when the page shows a single list with no heading. */
    tab: AccountTab | null;
    entries: readonly AccountEntry[];
}>;

/**
 * Everything at once lists each agent under its own heading, so a row holds cards of one kind with the same
 * limits, and so the same height; an agent's own tab, or a page with a single agent, is one plain list.
 */
export function groupAccountEntriesIntoSections(
    entries: readonly AccountEntry[],
    tab: AccountsTabId,
): readonly AccountSection[] {
    if (tab !== 'all') return entries.length > 0 ? [{ tab: null, entries }] : [];
    const sections = TAB_ORDER
        .map((sectionTab) => ({ tab: sectionTab, entries: entries.filter((entry) => entry.tab === sectionTab) }))
        .filter((section) => section.entries.length > 0);
    return sections.length > 1 ? sections : sections.map((section) => ({ tab: null, entries: section.entries }));
}

/** One card width for every row, so a short last row lines up with the rows above it. */
export function resolveAccountGridItemWidth(containerWidthPx: number): number {
    const columns = Math.min(
        GRID_MAX_COLUMNS,
        Math.max(1, Math.floor((containerWidthPx + ACCOUNT_GRID_GAP_PX) / (GRID_MIN_ITEM_WIDTH_PX + ACCOUNT_GRID_GAP_PX))),
    );
    return Math.max(0, Math.floor((containerWidthPx - ACCOUNT_GRID_GAP_PX * (columns - 1)) / columns));
}

/** Parses a typed priority integer; empty input resets to 0, and non-integers or out-of-range values return null. */
export function parseAgyAccountPriorityInput(raw: string): number | null {
    const trimmed = raw.trim();
    if (trimmed === '') return 0;
    if (!/^[+-]?\d+$/u.test(trimmed)) return null;
    const parsed = AgyAccountPrioritySchema.safeParse(Number(trimmed));
    return parsed.success ? parsed.data : null;
}
