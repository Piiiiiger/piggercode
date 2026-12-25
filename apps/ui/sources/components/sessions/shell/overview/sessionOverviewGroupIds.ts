import type { SessionListViewItem } from '@/sync/domains/session/listing/sessionListViewData';

/**
 * The groups above the folder tree, in the order they show: sessions with something for the user, sessions at
 * work, and all the others.
 */
export const SESSION_OVERVIEW_GROUPS = ['needsYou', 'working', 'idle'] as const;
export type SessionOverviewGroup = (typeof SESSION_OVERVIEW_GROUPS)[number];

/** A group's key among the list's folded groups, and its rows' group key. `idle` keeps the key it was folded by before. */
export const SESSION_OVERVIEW_GROUP_KEYS: Readonly<Record<SessionOverviewGroup, string>> = {
    needsYou: 'overview:needs-you',
    working: 'overview:working',
    idle: 'recent',
};

/** The group above the tree an item is a row of; null for a row of the list itself. */
export function readSessionOverviewGroup(
    item: Pick<Extract<SessionListViewItem, { type: 'session' }>, 'groupKind' | 'groupKey'>,
): SessionOverviewGroup | null {
    if (item.groupKind !== 'overview') return null;
    return SESSION_OVERVIEW_GROUPS.find((group) => SESSION_OVERVIEW_GROUP_KEYS[group] === item.groupKey) ?? null;
}
