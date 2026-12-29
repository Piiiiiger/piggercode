import { useCallback, useMemo, useRef } from 'react';
import { useMachineCliDetectionTarget } from '@/sync/domains/state/storage';
import { useDaemonScopedMachineCapabilitiesCache } from '@/hooks/server/useDaemonScopedMachineCapabilitiesCache';
import type { CapabilitiesDetectRequest, CapabilityDetectResult, CliCapabilityData, TmuxCapabilityData } from '@/sync/api/capabilities/capabilitiesProtocol';
import { AGENT_IDS, type AgentId } from '@/agents/catalog/catalog';
import { CHECKLIST_IDS } from '@piggercode/protocol/checklists';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';
import { buildAgentCliCapabilityId } from '@/capabilities/agentCliCapabilityId';
import { CAPABILITIES_NEW_SESSION_STALE_MS } from '@/capabilities/requests';

export type CLIAvailability = Readonly<{
    available: Readonly<Record<AgentId, boolean | null>>; // null = unknown/loading, true = installed, false = not installed
    resolvedPath: Readonly<Record<AgentId, string | null>>; // null = unknown/not available
    resolvedCommand?: Readonly<Record<AgentId, string | null>>; // null = unknown/not available
    resolutionSource: Readonly<Record<AgentId, 'override' | 'system' | 'managed' | null>>;
    tmux: boolean | null;
    isDetecting: boolean; // Explicit loading state
    timestamp: number; // When detection completed
    error?: string; // Detection error message (for debugging)
    refresh: (next?: { bypassCache?: boolean }) => void;
}>;

export interface UseCLIDetectionOptions {
    /**
     * When false, the hook will be cache-only (no automatic detection refresh).
     */
    autoDetect?: boolean;
    /**
     * Optional explicit agent ids to scope the CLI capability request.
     * When omitted, the hook falls back to the canonical new-session checklist.
     */
    agentIds?: readonly AgentId[];
    /**
     * Optional explicit server scope for machine capability cache entries.
     */
    serverId?: string | null;
}

function readCliAvailable(result: CapabilityDetectResult | undefined): boolean | null {
    if (!result || !result.ok) return null;
    const data = result.data as Partial<CliCapabilityData> | undefined;
    return typeof data?.available === 'boolean' ? data.available : null;
}

function readCliResolvedPath(result: CapabilityDetectResult | undefined): string | null {
    if (!result || !result.ok) return null;
    const data = result.data as Partial<CliCapabilityData> | undefined;
    return typeof data?.resolvedPath === 'string' ? data.resolvedPath : null;
}

function readCliResolvedCommand(result: CapabilityDetectResult | undefined): string | null {
    if (!result || !result.ok) return null;
    const data = result.data as Partial<CliCapabilityData> | undefined;
    return typeof data?.resolvedCommand === 'string' ? data.resolvedCommand : null;
}

function readCliResolutionSource(result: CapabilityDetectResult | undefined): 'override' | 'system' | 'managed' | null {
    if (!result || !result.ok) return null;
    const data = result.data as Partial<CliCapabilityData> | undefined;
    return data?.resolutionSource === 'override' || data?.resolutionSource === 'system' || data?.resolutionSource === 'managed'
        ? data.resolutionSource
        : null;
}

function normalizeRequestedAgentIds(agentIds: readonly AgentId[] | null | undefined): AgentId[] {
    const normalized: AgentId[] = [];
    const seen = new Set<AgentId>();
    for (const agentId of agentIds ?? []) {
        if (!AGENT_IDS.includes(agentId)) continue;
        if (seen.has(agentId)) continue;
        seen.add(agentId);
        normalized.push(agentId);
    }
    return normalized;
}

function buildCliDetectionRequest(params: Readonly<{
    agentIds: readonly AgentId[];
    bypassCache?: boolean;
}>): CapabilitiesDetectRequest {
    const probe = params.bypassCache === true ? { params: { bypassCache: true } } : {};
    if (params.agentIds.length > 0) {
        return { requests: params.agentIds.map((agentId) => ({ id: buildAgentCliCapabilityId(agentId), ...probe })) };
    }
    if (params.bypassCache !== true) return { checklistId: CHECKLIST_IDS.NEW_SESSION };
    return {
        checklistId: CHECKLIST_IDS.NEW_SESSION,
        overrides: Object.fromEntries(AGENT_IDS.map((agentId) => [buildAgentCliCapabilityId(agentId), probe])),
    };
}

function readTmuxAvailable(result: CapabilityDetectResult | undefined): boolean | null {
    if (!result || !result.ok) return null;
    const data = result.data as Partial<TmuxCapabilityData> | undefined;
    return typeof data?.available === 'boolean' ? data.available : null;
}

export function useCLIDetection(machineId: string | null, options?: UseCLIDetectionOptions): CLIAvailability {
    const machineTarget = useMachineCliDetectionTarget(machineId);
    const isOnline = machineId ? machineTarget.isOnline : false;

    const agentIdsKey = stableJsonStringify(options?.agentIds ?? null);

    const scopedAgentIds = useMemo(() => normalizeRequestedAgentIds(options?.agentIds), [agentIdsKey]);
    const request = useMemo(() => buildCliDetectionRequest({ agentIds: scopedAgentIds }), [scopedAgentIds]);
    const requestKey = useMemo(() => JSON.stringify(request), [request]);
    const serverId = options?.serverId ?? null;

    const { state: cached, refresh } = useDaemonScopedMachineCapabilitiesCache({
        machineId,
        serverId,
        daemonStateVersion: machineTarget.daemonStateVersion,
        enabled: isOnline && options?.autoDetect !== false,
        request,
        staleMs: CAPABILITIES_NEW_SESSION_STALE_MS,
    });

    const lastSuccessfulDetectAtRef = useRef<number>(0);
    const fallbackDetectAtRef = useRef<number>(0);
    const lastStableValuesRef = useRef<Readonly<{
        signature: string;
        available: Readonly<Record<AgentId, boolean | null>>;
        resolvedPath: Readonly<Record<AgentId, string | null>>;
        resolvedCommand: Readonly<Record<AgentId, string | null>>;
        resolutionSource: Readonly<Record<AgentId, 'override' | 'system' | 'managed' | null>>;
        tmux: boolean | null;
        timestamp: number;
    }> | null>(null);

    const refreshStable = useCallback((next?: { bypassCache?: boolean }) => {
        if (!machineId || !isOnline) return;
        if (next?.bypassCache) {
            refresh({ request: buildCliDetectionRequest({ agentIds: scopedAgentIds, bypassCache: true }) });
            return;
        }
        refresh();
    }, [isOnline, machineId, refresh, scopedAgentIds]);

    return useMemo((): CLIAvailability => {
        if (!machineId || !isOnline) {
            const available: Record<AgentId, boolean | null> = {} as any;
            const resolvedPath: Record<AgentId, string | null> = {} as any;
            const resolvedCommand: Record<AgentId, string | null> = {} as any;
            const resolutionSource: Record<AgentId, 'override' | 'system' | 'managed' | null> = {} as any;
            for (const agentId of AGENT_IDS) {
                available[agentId] = null;
                resolvedPath[agentId] = null;
                resolvedCommand[agentId] = null;
                resolutionSource[agentId] = null;
            }
            return {
                available,
                resolvedPath,
                resolvedCommand,
                resolutionSource,
                tmux: null,
                isDetecting: false,
                timestamp: 0,
                refresh: refreshStable,
            };
        }

        const signature = `${machineId}:${serverId ?? ''}:${requestKey}`;
        const snapshot =
            cached.status === 'loaded'
                ? cached.snapshot
                : cached.status === 'loading'
                    ? cached.snapshot
                    : cached.status === 'error'
                        ? cached.snapshot
                        : undefined;

        const results = snapshot?.response.results ?? {};
        const resultsById = results as Record<string, CapabilityDetectResult | undefined>;
        const now = Date.now();
        const latestCheckedAt = Math.max(
            0,
            ...(Object.values(results)
                .map((r) => (r && typeof r.checkedAt === 'number' ? r.checkedAt : 0))),
        );

        if (cached.status === 'loaded' && latestCheckedAt > 0) {
            lastSuccessfulDetectAtRef.current = latestCheckedAt;
            fallbackDetectAtRef.current = 0;
        } else if (cached.status === 'loaded' && latestCheckedAt === 0 && lastSuccessfulDetectAtRef.current === 0 && fallbackDetectAtRef.current === 0) {
            // Older/broken snapshots could omit checkedAt values; keep a stable "loaded" timestamp
            // rather than flapping Date.now() on re-renders.
            fallbackDetectAtRef.current = now;
        }

        if (!snapshot) {
            const stable = lastStableValuesRef.current;
            if (stable && stable.signature === signature) {
                return {
                    available: stable.available,
                    resolvedPath: stable.resolvedPath,
                    resolvedCommand: stable.resolvedCommand,
                    resolutionSource: stable.resolutionSource,
                    tmux: stable.tmux,
                    isDetecting: cached.status === 'loading',
                    timestamp: stable.timestamp,
                    ...(cached.status === 'error' ? { error: 'Detection error' } : {}),
                    refresh: refreshStable,
                };
            }
            const available: Record<AgentId, boolean | null> = {} as any;
            const resolvedPath: Record<AgentId, string | null> = {} as any;
            const resolvedCommand: Record<AgentId, string | null> = {} as any;
            const resolutionSource: Record<AgentId, 'override' | 'system' | 'managed' | null> = {} as any;
            for (const agentId of AGENT_IDS) {
                available[agentId] = null;
                resolvedPath[agentId] = null;
                resolvedCommand[agentId] = null;
                resolutionSource[agentId] = null;
            }
            return {
                available,
                resolvedPath,
                resolvedCommand,
                resolutionSource,
                tmux: null,
                isDetecting: cached.status === 'loading',
                timestamp: 0,
                ...(cached.status === 'error' ? { error: 'Detection error' } : {}),
                refresh: refreshStable,
            };
        }

        const available: Record<AgentId, boolean | null> = {} as any;
        const resolvedPath: Record<AgentId, string | null> = {} as any;
        const resolvedCommand: Record<AgentId, string | null> = {} as any;
        const resolutionSource: Record<AgentId, 'override' | 'system' | 'managed' | null> = {} as any;
        for (const agentId of AGENT_IDS) {
            const capId = buildAgentCliCapabilityId(agentId);
            available[agentId] = readCliAvailable(resultsById[capId]);
            resolvedPath[agentId] = readCliResolvedPath(resultsById[capId]);
            resolvedCommand[agentId] = readCliResolvedCommand(resultsById[capId]);
            resolutionSource[agentId] = readCliResolutionSource(resultsById[capId]);
        }

        const nextTimestamp =
            lastSuccessfulDetectAtRef.current || latestCheckedAt || fallbackDetectAtRef.current || 0;
        lastStableValuesRef.current = {
            signature,
            available,
            resolvedPath,
            resolvedCommand,
            resolutionSource,
            tmux: readTmuxAvailable(results['tool.tmux']),
            timestamp: nextTimestamp,
        };

        return {
            available,
            resolvedPath,
            resolvedCommand,
            resolutionSource,
            tmux: readTmuxAvailable(results['tool.tmux']),
            isDetecting: cached.status === 'loading',
            timestamp: nextTimestamp,
            refresh: refreshStable,
        };
    }, [cached, isOnline, machineId, refreshStable, requestKey, serverId]);
}
