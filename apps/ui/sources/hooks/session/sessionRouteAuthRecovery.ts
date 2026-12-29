import type { SessionAuthSurfaceState } from '@/components/sessions/shell/sessionAuthSurfaceState';
import { resolveSessionAuthSurfaceState } from '@/components/sessions/shell/sessionAuthSurfaceState';
import { selectSyncErrorForServer } from '@/sync/runtime/connectivity/syncErrorScope';
import { createSessionRouteServerScope } from './sessionRouteServerScope';

type SessionRouteAuthRecoverySyncError = Readonly<{
    message: string;
    kind: 'auth' | 'config' | 'network' | 'server' | 'unknown';
    serverId?: string | null;
}> | null;

type SessionRouteParams = Readonly<Record<string, string | string[] | undefined>> | null | undefined;

export type SessionRouteAuthRecoveryState = Readonly<{
    sessionId: string;
    baseHref: string | null;
    currentRouteServerId: string | null;
    authSurfaceState: SessionAuthSurfaceState | null;
}>;

function normalizeRouteString(value: unknown): string {
    if (typeof value === 'string') return value.trim();
    if (Array.isArray(value)) return normalizeRouteString(value[0]);
    return '';
}

function normalizeServerId(value: string | null | undefined): string | null {
    const trimmed = String(value ?? '').trim();
    return trimmed.length > 0 ? trimmed : null;
}

export function resolveSessionRouteAuthRecoveryState(params: Readonly<{
    routeParams: SessionRouteParams;
    activeServerId: string | null | undefined;
    endpointStatus: unknown;
    syncError: SessionRouteAuthRecoverySyncError;
}>): SessionRouteAuthRecoveryState {
    const routeScope = createSessionRouteServerScope(params.routeParams);
    const sessionId = normalizeRouteString(params.routeParams?.id);
    const currentRouteServerId = routeScope.serverId ?? normalizeServerId(params.activeServerId);
    const scopedSyncError = selectSyncErrorForServer(params.syncError, currentRouteServerId);
    const effectiveEndpointStatus = currentRouteServerId === normalizeServerId(params.activeServerId)
        ? params.endpointStatus
        : 'idle';

    return {
        sessionId,
        baseHref: sessionId ? routeScope.buildHref(sessionId) : null,
        currentRouteServerId,
        authSurfaceState: resolveSessionAuthSurfaceState({
            endpointStatus: effectiveEndpointStatus,
            syncError: scopedSyncError,
        }),
    };
}
