type SeededSessionViewContentWidth = Readonly<{
    measuredWidthPx: number;
    windowWidthPx: number;
}>;

// First-frame width source for the session content area, keyed by a STABLE pane/surface id (never by
// session id). The inner session subtree remounts on every session switch (`key={sessionId}`), which
// would otherwise reset the measured content width to `null` and flip the bottom spacing for one frame
// on narrow/multi-pane layouts. Persisting the last measured width per pane surface lets the remounted
// subtree seed its first committed frame with the settled width.
//
// The cache is intentionally invalidated whenever the window width changes (a real resize), so a stale
// pane width is never reused after the layout actually changed. Keying by pane/surface (not session)
// also prevents one pane's width from leaking into another pane.
const sessionViewContentWidthBySurface = new Map<string, SeededSessionViewContentWidth>();

export function forgetSessionViewContentWidthSurface(surfaceId: string): void {
    sessionViewContentWidthBySurface.delete(surfaceId);
}
