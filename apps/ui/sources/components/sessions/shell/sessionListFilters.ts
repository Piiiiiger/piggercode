import type { SessionListViewItem } from '@/sync/domains/state/storage';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';

import { sessionTagKey } from './sessionTagUtils';
import { isSessionListPrimaryHeaderKind } from './sessionListPrimaryHeader';

export type SessionListHeaderFilterInput = Readonly<{
    searchQuery: string;
    selectedTags: ReadonlyArray<string>;
    searchableTextBySessionKey: Readonly<Record<string, string>>;
    memoryMatchedSessionKeys?: ReadonlySet<string>;
}>;

export type SessionListHeaderFilterState = SessionListHeaderFilterInput & Readonly<{
    sessionTags: Readonly<Record<string, readonly string[]>>;
}>;

function normalizeSearchTokens(query: string): string[] {
    return query
        .trim()
        .toLocaleLowerCase()
        .split(/\s+/)
        .map((token) => token.trim())
        .filter(Boolean);
}

function buildSessionKey(item: Extract<SessionListViewItem, { type: 'session' }>): string | null {
    const serverId = String(item.serverId ?? '').trim();
    const sessionId = String(item.session?.id ?? '').trim();
    if (!serverId || !sessionId) return null;
    return sessionTagKey(serverId, sessionId);
}

function sessionMatchesSelectedTags(
    sessionKey: string | null,
    selectedTags: ReadonlySet<string>,
    sessionTags: Readonly<Record<string, readonly string[]>>,
): boolean {
    if (selectedTags.size === 0) return true;
    if (!sessionKey) return false;
    const tags = sessionTags[sessionKey] ?? [];
    return tags.some((tag) => selectedTags.has(tag));
}

function appendSearchText(parts: string[], value: string | null | undefined): void {
    if (typeof value !== 'string') return;
    const trimmed = value.trim();
    if (trimmed.length > 0) parts.push(trimmed);
}

function buildSessionSearchText(
    item: Extract<SessionListViewItem, { type: 'session' }>,
    sessionKey: string | null,
    searchableTextBySessionKey: Readonly<Record<string, string>>,
): string {
    const metadata = item.session.metadata;
    const parts: string[] = [];
    appendSearchText(parts, metadata?.name);
    appendSearchText(parts, metadata?.summaryText);
    // As the list shows it: every path starts with the home folder, whose name would match them all.
    appendSearchText(parts, metadata?.path ? formatPathRelativeToHome(metadata.path, metadata.homeDir ?? undefined) : undefined);
    appendSearchText(parts, metadata?.host);
    appendSearchText(parts, metadata?.machineId);
    appendSearchText(parts, sessionKey ? searchableTextBySessionKey[sessionKey] : undefined);
    return parts.join('\n').toLocaleLowerCase();
}

function sessionMatchesSearch(
    item: Extract<SessionListViewItem, { type: 'session' }>,
    sessionKey: string | null,
    searchTokens: ReadonlyArray<string>,
    searchableTextBySessionKey: Readonly<Record<string, string>>,
    memoryMatchedSessionKeys: ReadonlySet<string> | null | undefined,
): boolean {
    if (searchTokens.length === 0) return true;
    if (sessionKey && memoryMatchedSessionKeys?.has(sessionKey)) return true;
    const haystack = buildSessionSearchText(item, sessionKey, searchableTextBySessionKey);
    if (!haystack) return false;
    const path = item.session.metadata?.path?.toLocaleLowerCase();
    // A whole path, as copied from a terminal, is found too.
    return searchTokens.every((token) => haystack.includes(token) || (token.startsWith('/') && path?.startsWith(token)));
}

export function hasActiveSessionListHeaderFilters(input: Pick<SessionListHeaderFilterInput, 'searchQuery' | 'selectedTags'> | null | undefined): boolean {
    if (!input) return false;
    return input.searchQuery.trim().length > 0 || input.selectedTags.length > 0;
}

function isPrimarySessionListHeader(item: Extract<SessionListViewItem, { type: 'header' }>): boolean {
    return isSessionListPrimaryHeaderKind(item.headerKind);
}

type ListHeader = Extract<SessionListViewItem, { type: 'header' }>;

/**
 * Explorer folders above a match stay; folders at `depth` or deeper are siblings or cousins of
 * what comes next, so they are dropped while still pending.
 */
function dropPendingPathFoldersFromDepth(pending: ListHeader[], depth: number): ListHeader[] {
    return pending.filter((header) => header.headerKind !== 'pathFolder' || (header.depth ?? 0) < depth);
}

export function filterSessionListItemsForHeaderControls(
    items: ReadonlyArray<SessionListViewItem>,
    input: SessionListHeaderFilterState,
): SessionListViewItem[] {
    if (!hasActiveSessionListHeaderFilters(input)) return items as SessionListViewItem[];

    const searchTokens = normalizeSearchTokens(input.searchQuery);
    const selectedTags = new Set(input.selectedTags);
    const result: SessionListViewItem[] = [];
    let pendingHeaders: Extract<SessionListViewItem, { type: 'header' }>[] = [];
    let fallbackHeader: Extract<SessionListViewItem, { type: 'header' }> | null = null;

    for (const item of items) {
        if (item.type === 'header') {
            if (isPrimarySessionListHeader(item)) {
                fallbackHeader ??= item;
                pendingHeaders = [item];
            } else if (item.headerKind === 'pathFolder') {
                pendingHeaders = [...dropPendingPathFoldersFromDepth(pendingHeaders, item.depth ?? 0), item];
            } else {
                pendingHeaders.push(item);
            }
            continue;
        }

        const key = buildSessionKey(item);
        if (
            !sessionMatchesSelectedTags(key, selectedTags, input.sessionTags)
            || !sessionMatchesSearch(item, key, searchTokens, input.searchableTextBySessionKey, input.memoryMatchedSessionKeys)
        ) {
            continue;
        }

        if (item.treeKey) {
            pendingHeaders = dropPendingPathFoldersFromDepth(pendingHeaders, item.folderDepth ?? 0);
        }
        if (pendingHeaders.length > 0) {
            result.push(...pendingHeaders);
            pendingHeaders = [];
        }
        result.push(item);
    }

    // With nothing left, the first header stays: its controls are how a tag filter is taken off again.
    return result.length === 0 && fallbackHeader ? [fallbackHeader] : result;
}
