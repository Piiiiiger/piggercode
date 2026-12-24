export const SESSION_LIST_PLACEMENT_MODE_VALUES = ['off', 'global', 'withinGroups'] as const;

export type SessionListPlacementMode = typeof SESSION_LIST_PLACEMENT_MODE_VALUES[number];

export function normalizeSessionListPlacementMode(value: unknown): SessionListPlacementMode {
    return value === 'global' || value === 'withinGroups' ? value : 'off';
}

export const SESSION_LIST_ATTENTION_PROMOTION_MODE_VALUES = SESSION_LIST_PLACEMENT_MODE_VALUES;
export const SESSION_LIST_WORKING_PLACEMENT_MODE_VALUES = SESSION_LIST_PLACEMENT_MODE_VALUES;

export type SessionListAttentionPromotionMode = SessionListPlacementMode;
export type SessionListWorkingPlacementMode = SessionListPlacementMode;

export type SessionListAttentionPromotionReason =
    | 'action_required'
    | 'permission_required'
    | 'failed'
    | 'ready'
    | 'unread'
    | 'reminder'
    | 'standing';

/** The order of sessions waiting for the user, by why they wait: the list's attention band and the groups above the explorer share it. */
export const SESSION_LIST_ATTENTION_REASON_PRIORITY: Readonly<Record<SessionListAttentionPromotionReason, number>> = {
    action_required: 0,
    permission_required: 1,
    failed: 2,
    ready: 3,
    unread: 4,
    // Standing is the floor of the band: it only reaches sessions whose own
    // signals place them nowhere, so it always sorts behind every earned reason.
    standing: 5,
    reminder: 5,
};

export function normalizeSessionListAttentionPromotionMode(value: unknown): SessionListAttentionPromotionMode {
    return normalizeSessionListPlacementMode(value);
}

export function normalizeSessionListWorkingPlacementMode(value: unknown): SessionListWorkingPlacementMode {
    return normalizeSessionListPlacementMode(value);
}
