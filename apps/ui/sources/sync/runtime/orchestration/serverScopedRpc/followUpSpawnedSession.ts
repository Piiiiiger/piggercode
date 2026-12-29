import type { Session } from '@/sync/domains/state/storageTypes';
import { delay } from '@/utils/timing/time';

export type EnsureSessionVisibleForMessageRoute = (
    sessionId: string,
    options?: Readonly<{ forceRefresh?: boolean; serverId?: string }>,
) => Promise<unknown>;

// This covers only bounded server-to-client sync propagation after spawn already resolved.
// Provider startup remains owned by the spawn RPC and nonce-settlement budgets.
const POST_SPAWN_SESSION_VISIBILITY_GRACE_MAX_MS = 10_000;
const POST_SPAWN_SESSION_VISIBILITY_POLL_INTERVAL_MS = 250;

async function ensureSessionHydratedForNavigation(params: Readonly<{
    sessionId: string;
    serverId?: string | null;
    contextTimeoutMs: number;
    getStoredSession: (sessionId: string) => Session | null;
    ensureSessionVisibleForMessageRoute?: EnsureSessionVisibleForMessageRoute;
    isLocalSessionReady?: (session: Session) => boolean;
    sleep: (ms: number) => Promise<void>;
    now: () => number;
    visibilityGraceMs: number;
}>): Promise<Session> {
    const graceMs = Math.max(0, Math.min(
        params.visibilityGraceMs,
        POST_SPAWN_SESSION_VISIBILITY_GRACE_MAX_MS,
        params.contextTimeoutMs,
    ));
    const deadlineMs = params.now() + graceMs;
    const serverId = String(params.serverId ?? '').trim();

    while (true) {
        if (typeof params.ensureSessionVisibleForMessageRoute === 'function') {
            await params.ensureSessionVisibleForMessageRoute(
                params.sessionId,
                serverId ? { forceRefresh: true, serverId } : { forceRefresh: true },
            );
        }

        const session = params.getStoredSession(params.sessionId);
        if (session && (!params.isLocalSessionReady || params.isLocalSessionReady(session))) {
            return session;
        }

        const remainingMs = deadlineMs - params.now();
        if (remainingMs <= 0) {
            throw new Error('Created session is not available locally yet');
        }
        await params.sleep(Math.min(POST_SPAWN_SESSION_VISIBILITY_POLL_INTERVAL_MS, remainingMs));
    }
}

/**
 * Wait for bounded server-to-client propagation after a successful spawn before
 * requiring the created session to be locally routable.
 */
export async function requireSpawnedSessionVisibleForRoute(params: Readonly<{
    sessionId: string;
    serverId?: string | null;
    getStoredSession: (sessionId: string) => Session | null;
    ensureSessionVisibleForMessageRoute?: EnsureSessionVisibleForMessageRoute | null;
}>): Promise<Session> {
    return await ensureSessionHydratedForNavigation({
        sessionId: params.sessionId,
        serverId: params.serverId,
        contextTimeoutMs: POST_SPAWN_SESSION_VISIBILITY_GRACE_MAX_MS,
        getStoredSession: params.getStoredSession,
        ...(params.ensureSessionVisibleForMessageRoute
            ? { ensureSessionVisibleForMessageRoute: params.ensureSessionVisibleForMessageRoute }
            : {}),
        sleep: delay,
        now: Date.now,
        visibilityGraceMs: POST_SPAWN_SESSION_VISIBILITY_GRACE_MAX_MS,
    });
}
