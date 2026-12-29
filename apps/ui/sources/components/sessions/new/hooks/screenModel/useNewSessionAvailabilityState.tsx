import * as React from 'react';

import {
    getAgentCore,
    getNewSessionInstallableDepKeys,
    type AgentId,
} from '@/agents/catalog/catalog';
import {
    resolveProviderAgentIdForBackendTarget,
    type ResolvedBackendCatalogEntry,
} from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { ensureAgentInstallablesBackground } from '@/capabilities/ensureAgentInstallablesBackground';
import { CAPABILITIES_REQUEST_NEW_SESSION } from '@/capabilities/requests';
import { useCLIDetection } from '@/hooks/auth/useCLIDetection';
import { useDaemonScopedMachineCapabilitiesCache } from '@/hooks/server/useDaemonScopedMachineCapabilitiesCache';
import type { AIBackendProfile } from '@/sync/domains/profiles/profileCompatibility';
import { isProfileCompatibleWithBackendTarget } from '@/sync/domains/profiles/profileCompatibility';
import {
    applyCliWarningDismissal,
    isCliWarningDismissed,
    type DismissedCliWarnings,
} from '@/agents/runtime/cliWarnings';
import { canAgentResume } from '@/agents/runtime/resumeCapabilities';
import { isAgentSelectableForNewSession, resolveProfileAvailabilityForNewSession } from '@/components/sessions/new/modules/newSessionAgentSelection';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { runAfterInteractionsWithFallback } from '@/utils/timing/runAfterInteractionsWithFallback';
import { isMachineOnline } from '@/utils/sessions/machineUtils';
import type { Machine } from '@/sync/domains/state/storageTypes';
import type { Settings } from '@/sync/domains/settings/settings';
import { resolveMachineSpawnReadiness } from '@/sync/domains/machines/identity/resolveMachineSpawnReadiness';

import { useStableValueBySignature } from '@/hooks/ui/useStableValueBySignature';

type ProfileAvailability = Readonly<{ available: boolean; reason?: string }>;

const TEMPORARY_CLI_WARNING_GLOBAL_MACHINE_KEY = '__global__';
const temporaryHiddenCliWarningKeysByMachineId: Record<string, Readonly<Record<string, boolean>>> = {};

function readTemporaryHiddenCliWarningKeys(machineId: string | null | undefined): Readonly<Record<string, boolean>> {
    const key = machineId ?? TEMPORARY_CLI_WARNING_GLOBAL_MACHINE_KEY;
    return temporaryHiddenCliWarningKeysByMachineId[key] ?? {};
}

function writeTemporaryHiddenCliWarningKey(machineId: string | null | undefined, warningKey: string): void {
    const key = machineId ?? TEMPORARY_CLI_WARNING_GLOBAL_MACHINE_KEY;
    const existing = temporaryHiddenCliWarningKeysByMachineId[key] ?? {};
    temporaryHiddenCliWarningKeysByMachineId[key] = { ...existing, [warningKey]: true };
}

export function useNewSessionAvailabilityState(params: Readonly<{
    selectedMachineId: string | null;
    selectedMachine: Machine | null;
    capabilityServerId: string;
    settings: Settings;
    agentType: AgentId;
    resolvedBackendEntries: readonly ResolvedBackendCatalogEntry[];
    machines: ReadonlyArray<Machine>;
    dismissedCliWarnings: DismissedCliWarnings | null | undefined;
    setDismissedCliWarnings: (next: DismissedCliWarnings) => void;
    allProfiles: ReadonlyArray<AIBackendProfile>;
}>) {
    const cliAvailability = useCLIDetection(params.selectedMachineId, {
        autoDetect: false,
        serverId: params.capabilityServerId,
    });
    const cliAvailabilityAvailableSignature = React.useMemo(
        () => stableJsonStringify(cliAvailability.available),
        [cliAvailability.available],
    );
    const stableCliAvailabilityAvailable = useStableValueBySignature(
        cliAvailability.available,
        cliAvailabilityAvailableSignature,
    );
    const { state: selectedMachineCapabilities, refresh: refreshSelectedMachineCapabilities } = useDaemonScopedMachineCapabilitiesCache({
        machineId: params.selectedMachineId,
        serverId: params.capabilityServerId,
        daemonStateVersion: params.selectedMachine?.daemonStateVersion ?? 0,
        enabled: false,
        request: CAPABILITIES_REQUEST_NEW_SESSION,
    });
    const selectedMachineCapabilitiesSnapshot = React.useMemo(() => {
        return selectedMachineCapabilities.status === 'loaded'
            ? selectedMachineCapabilities.snapshot
            : selectedMachineCapabilities.status === 'loading'
                ? selectedMachineCapabilities.snapshot
                : selectedMachineCapabilities.status === 'error'
                    ? selectedMachineCapabilities.snapshot
                    : undefined;
    }, [selectedMachineCapabilities]);

    const showResumePicker = React.useMemo(() => {
        return canAgentResume(params.agentType, { accountSettings: params.settings });
    }, [params.agentType, params.settings]);

    const installsInBackground = React.useMemo(
        () => getNewSessionInstallableDepKeys(params.agentType, params.settings).length > 0,
        [params.agentType, params.settings],
    );
    const cliDetectionSelectionTimestamp = cliAvailability.timestamp > 0 ? 1 : 0;

    const isAgentSelectable = React.useCallback((agentId: AgentId): boolean => {
        return isAgentSelectableForNewSession({
            agentId,
            detectionTimestamp: cliDetectionSelectionTimestamp,
            availabilityById: stableCliAvailabilityAvailable,
        });
    }, [cliDetectionSelectionTimestamp, stableCliAvailabilityAvailable]);

    const isBackendEntrySelectable = React.useCallback((entry: ResolvedBackendCatalogEntry): boolean => {
        return isAgentSelectable(entry.builtInAgentId ?? resolveProviderAgentIdForBackendTarget(entry.target));
    }, [isAgentSelectable]);

    const selectedMachineOnline = React.useMemo(() => {
        if (!params.selectedMachineId) return false;
        const machine = params.selectedMachine;
        if (!machine) return false;
        return isMachineOnline(machine);
    }, [
        params.selectedMachineId,
        params.selectedMachine?.active,
        params.selectedMachine?.activeAt,
        params.selectedMachine?.revokedAt,
    ]);

    const selectedMachineSpawnReadiness = React.useMemo(() => {
        const rpcAvailable =
            selectedMachineCapabilities.status === 'loaded'
                ? true
                : selectedMachineCapabilities.status === 'loading'
                    ? 'probing'
                    : selectedMachineCapabilities.status === 'error'
                        ? 'unknown'
                        : selectedMachineOnline
                            ? 'unknown'
                            : undefined;
        const keyAvailable = rpcAvailable === true
            ? true
            : rpcAvailable === 'probing'
                ? 'probing'
                : rpcAvailable === 'unknown'
                    ? 'unknown'
                    : undefined;
        return resolveMachineSpawnReadiness({
            selectedMachineId: params.selectedMachineId,
            machine: params.selectedMachine,
            rpcAvailable,
            keyAvailable,
            requireExactSpawnReadiness: true,
        });
    }, [
        params.selectedMachine,
        params.selectedMachineId,
        selectedMachineCapabilities.status,
        selectedMachineOnline,
    ]);

    const initialRefreshKey = React.useMemo(() => {
        const machineId = String(params.selectedMachineId ?? '').trim();
        if (!machineId) return null;
        const serverId = String(params.capabilityServerId ?? '').trim() || 'active';
        return `${serverId}:${machineId}`;
    }, [params.capabilityServerId, params.selectedMachineId]);

    const initialRefreshHandledKeyRef = React.useRef<string | null>(null);

    React.useEffect(() => {
        if (!initialRefreshKey) return;
        if (!selectedMachineOnline) {
            initialRefreshHandledKeyRef.current = null;
            return;
        }

        // Guard against effect churn (e.g. refresh callback identity changes due to
        // upstream server switching / hot reload / hook rebuilds). The initial “probe wave”
        // should run once per (serverId,machineId) while the machine remains online.
        if (initialRefreshHandledKeyRef.current === initialRefreshKey) return;
        initialRefreshHandledKeyRef.current = initialRefreshKey;

        return runAfterInteractionsWithFallback(() => {
            // Bypass daemon-side probe caches so newly installed CLIs become selectable immediately.
            cliAvailability.refresh({ bypassCache: true });
            refreshSelectedMachineCapabilities();
        });
    }, [cliAvailability.refresh, initialRefreshKey, refreshSelectedMachineCapabilities, selectedMachineOnline]);

    React.useEffect(() => {
        if (!params.selectedMachineId) return;
        if (!installsInBackground) return;

        const selectedMachineId = params.selectedMachineId;
        const machine = params.machines.find((candidate) => candidate.id === params.selectedMachineId);
        if (!machine || resolveMachineSpawnReadiness({
            selectedMachineId,
            machine,
            rpcAvailable: selectedMachineCapabilities.status === 'loaded' ? true : 'unknown',
            keyAvailable: selectedMachineCapabilities.status === 'loaded' ? true : 'unknown',
            requireExactSpawnReadiness: true,
        }).status !== 'ready') return;

        return runAfterInteractionsWithFallback(() => {
            fireAndForget(
                ensureAgentInstallablesBackground({
                    agentId: params.agentType,
                    machineId: selectedMachineId,
                    serverId: params.capabilityServerId,
                    settings: params.settings,
                }),
                { tag: `NewSessionScreenModel.installables.ensure.${params.agentType}` },
            );
        });
    }, [
        installsInBackground,
        params.agentType,
        params.capabilityServerId,
        params.machines,
        params.selectedMachineId,
        params.settings,
        selectedMachineCapabilities.status,
    ]);

    const [hiddenCliWarningKeys, setHiddenCliWarningKeys] = React.useState<Record<string, boolean>>(() => ({
        ...readTemporaryHiddenCliWarningKeys(params.selectedMachineId),
    }));
    React.useEffect(() => {
        setHiddenCliWarningKeys({
            ...readTemporaryHiddenCliWarningKeys(params.selectedMachineId),
        });
    }, [params.selectedMachineId]);

    const isCliBannerDismissed = React.useCallback((agentId: AgentId): boolean => {
        const warningKey = getAgentCore(agentId).cli.detectKey;
        if (hiddenCliWarningKeys[warningKey] === true) return true;
        return isCliWarningDismissed({ dismissed: params.dismissedCliWarnings, machineId: params.selectedMachineId, warningKey });
    }, [hiddenCliWarningKeys, params.dismissedCliWarnings, params.selectedMachineId]);

    const dismissCliBanner = React.useCallback((agentId: AgentId, scope: 'machine' | 'global' | 'temporary') => {
        const warningKey = getAgentCore(agentId).cli.detectKey;
        if (scope === 'temporary') {
            writeTemporaryHiddenCliWarningKey(params.selectedMachineId, warningKey);
            setHiddenCliWarningKeys((prev) => ({ ...prev, [warningKey]: true }));
            return;
        }
        params.setDismissedCliWarnings(
            applyCliWarningDismissal({
                dismissed: params.dismissedCliWarnings,
                machineId: params.selectedMachineId,
                warningKey,
                scope,
            }),
        );
    }, [params.dismissedCliWarnings, params.selectedMachineId, params.setDismissedCliWarnings]);

    const getCompatibleProfileBackendEntries = React.useCallback((profile: AIBackendProfile) => {
        return params.resolvedBackendEntries.filter((entry) => isProfileCompatibleWithBackendTarget(profile, entry.target));
    }, [params.resolvedBackendEntries]);

    const isProfileAvailable = React.useCallback((profile: AIBackendProfile): ProfileAvailability => {
        return resolveProfileAvailabilityForNewSession({
            candidateBackendEntries: getCompatibleProfileBackendEntries(profile),
            detectionTimestamp: cliDetectionSelectionTimestamp,
            availabilityById: stableCliAvailabilityAvailable,
        });
    }, [cliDetectionSelectionTimestamp, getCompatibleProfileBackendEntries, stableCliAvailabilityAvailable]);

    const profileAvailabilityById = React.useMemo(() => {
        const map = new Map<string, ProfileAvailability>();
        for (const profile of params.allProfiles) {
            map.set(profile.id, isProfileAvailable(profile));
        }
        return map;
    }, [isProfileAvailable, params.allProfiles]);

    return {
        cliAvailability,
        selectedMachineCapabilitiesSnapshot,
        selectedMachineSpawnReadiness,
        showResumePicker,
        isAgentSelectable,
        isBackendEntrySelectable,
        isCliBannerDismissed,
        dismissCliBanner,
        getCompatibleProfileBackendEntries,
        profileAvailabilityById,
    };
}
