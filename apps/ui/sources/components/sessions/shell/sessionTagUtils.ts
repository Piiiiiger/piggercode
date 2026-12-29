export function sessionTagKey(serverId: string, sessionId: string): string {
    return `${serverId}:${sessionId}`;
}

export function getTagsForSession(
    sessionTagsV1: Record<string, string[]> | null | undefined,
    key: string,
): string[] {
    return sessionTagsV1?.[key] ?? [];
}

export function getAllKnownTags(
    sessionTagsV1: Record<string, string[]> | null | undefined,
): string[] {
    if (!sessionTagsV1) return [];
    const all = new Set<string>();
    for (const tags of Object.values(sessionTagsV1)) {
        for (const tag of tags) all.add(tag);
    }
    return Array.from(all).sort();
}
