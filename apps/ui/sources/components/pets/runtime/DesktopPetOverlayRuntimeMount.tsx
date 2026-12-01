import * as React from 'react';
import { Platform } from 'react-native';

import {
    resolveDesktopPetOverlayGeometry,
} from '@/components/pets/desktop/desktopPetOverlayGeometry';
import {
    listenDesktopPetOverlayShowMainWindowRequested,
    takePendingDesktopPetOverlayShowMainWindowRequest,
    type DesktopPetOverlayShowMainWindowRequestedPayload,
} from '@/components/pets/desktop/bridge/desktopPetOverlayBridge';
import { DesktopPetOverlayRuntime } from '@/components/pets/desktop/runtime/DesktopPetOverlayRuntime';
import { isDesktopPetOverlayWindowContext } from '@/components/pets/desktop/runtime/isDesktopPetOverlayWindowContext';
import {
    normalizeDesktopPetOverlayFeatureState,
    resolveDesktopPetOverlayPolicy,
    shouldShowDesktopPetOverlay,
} from '@/components/pets/desktop/policy/resolveDesktopPetOverlayPolicy';
import {
    usePetCompanionActivityState,
    type PetCompanionActivityState,
} from '@/components/pets/state/usePetCompanionActivityState';
import { useDesktopPetOverlayPetUnavailable } from '@/components/pets/desktop/bridge/desktopPetOverlayPetAvailability';
import { useSelectedPetPackage } from '@/components/pets/source/useSelectedPetPackage';
import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';
import { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { resolveServerIdForSessionIdFromLocalCache } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerIdForSessionIdFromLocalCache';
import { storage, useLocalSettings, useSettings } from '@/sync/domains/state/storage';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { isTauriDesktop } from '@/utils/platform/tauri';

const EMPTY_DESKTOP_PET_ACTIVITY: PetCompanionActivityState = {
    state: 'idle',
    reason: 'idle',
    sessionId: null,
    trayItems: [],
};

function useDesktopPetOverlayMainWindowRequests(): void {
    const navigateToSession = useNavigateToSession();
    const actionExecutor = React.useMemo(
        () => createDefaultActionExecutor({
            resolveServerIdForSessionId: resolveServerIdForSessionIdFromLocalCache,
            openSession: (sessionId) => navigateToSession(sessionId),
        }),
        [navigateToSession],
    );

    React.useEffect(() => {
        let active = true;
        let unsubscribe: (() => void) | null = null;
        const openRequestedSession = (payload: DesktopPetOverlayShowMainWindowRequestedPayload | null | undefined) => {
            if (!active || !payload) return;
            const sessionId = typeof payload.targetSessionId === 'string' ? payload.targetSessionId.trim() : '';
            if (!sessionId) return;

            fireAndForget(actionExecutor.execute(
                'session.open',
                { sessionId },
                { defaultSessionId: sessionId },
            ), {
                tag: 'DesktopPetOverlayRuntimeMount.openRequestedSession',
            });
        };

        listenDesktopPetOverlayShowMainWindowRequested(openRequestedSession).then((nextUnsubscribe) => {
            if (!active) {
                nextUnsubscribe();
                return;
            }
            unsubscribe = nextUnsubscribe;
        }).catch(() => undefined);

        void takePendingDesktopPetOverlayShowMainWindowRequest()
            .then(openRequestedSession)
            .catch(() => undefined);

        return () => {
            active = false;
            unsubscribe?.();
        };
    }, [actionExecutor]);
}

export function DesktopPetOverlayRuntimeMount(): React.ReactElement | null {
    if (Platform.OS !== 'web' || !isTauriDesktop() || isDesktopPetOverlayWindowContext()) {
        return null;
    }

    return <TauriDesktopPetOverlayRuntimeMount />;
}

function TauriDesktopPetOverlayRuntimeMount(): React.ReactElement | null {
    useDesktopPetOverlayMainWindowRequests();
    const isDataReady = storage((state) => state.isDataReady);
    const accountPetsHydrated = storage(
        (state) => state.accountPetsLoaded !== false || Object.keys(state.accountPetsById ?? {}).length > 0,
    );
    const settings = useSettings();
    const localSettings = useLocalSettings();
    const companionDecision = useFeatureDecision('pets.companion');
    const syncDecision = useFeatureDecision('pets.sync');
    const companionFeatureState = normalizeDesktopPetOverlayFeatureState(companionDecision);
    const syncFeatureState = normalizeDesktopPetOverlayFeatureState(syncDecision);
    const selectedPetPackage = useSelectedPetPackage();
    const overlayPetUnavailable = useDesktopPetOverlayPetUnavailable();
    const policy = React.useMemo(() => resolveDesktopPetOverlayPolicy({
        companionFeatureState,
        accountSettings: settings,
        localSettings,
    }), [companionFeatureState, localSettings, settings]);
    const compactGeometry = React.useMemo(
        () => resolveDesktopPetOverlayGeometry(localSettings.petsCompanionSizeScale),
        [localSettings.petsCompanionSizeScale],
    );
    const compactWindow = React.useMemo(() => ({
        width: compactGeometry.windowWidth,
        height: compactGeometry.windowHeight,
    }), [compactGeometry.windowHeight, compactGeometry.windowWidth]);

    // Until the overlay has its pet on screen (it says so; this window does not load the spritesheet itself), its
    // always-on-top window is an empty box: it must let clicks through. It stays up rather than parked, because WebKit
    // suspends a parked window's timers and the overlay could not ask again after a failed load.
    const overlayPolicy = React.useMemo(
        () => (overlayPetUnavailable && !policy.inputLocked ? { ...policy, inputLocked: true } : policy),
        [overlayPetUnavailable, policy],
    );

    if (
        !policy.enabled
        || !selectedPetPackage.enabled
        || !selectedPetPackage.source
    ) {
        const needsSyncDecision =
            localSettings.petsSelectedPetOverride.kind === 'inherit'
            && settings.petsSelectedPetRef.kind === 'accountPet';
        const isSettling =
            !isDataReady
            || companionFeatureState === 'unknown'
            || (
                needsSyncDecision
                && (
                    syncFeatureState === 'unknown'
                    || (syncFeatureState === 'enabled' && !accountPetsHydrated)
                )
            );
        if (isSettling) {
            return null;
        }
        return (
            <DesktopPetOverlayRuntime
                visible={false}
                expanded={false}
                window={compactWindow}
                nativeMouseTrackingEnabled={false}
                activity={EMPTY_DESKTOP_PET_ACTIVITY}
                policy={policy}
            />
        );
    }

    return (
        <TauriDesktopPetOverlayActivityRuntimeMount
            localSettings={localSettings}
            policy={overlayPolicy}
        />
    );
}

function TauriDesktopPetOverlayActivityRuntimeMount(props: Readonly<{
    localSettings: ReturnType<typeof useLocalSettings>;
    policy: ReturnType<typeof resolveDesktopPetOverlayPolicy>;
}>): React.ReactElement {
    const activity = usePetCompanionActivityState();
    const visible = shouldShowDesktopPetOverlay({ policy: props.policy, activity });
    const expanded = activity.trayItems.length > 0;
    const nativeMouseTrackingEnabled =
        visible
        && props.policy.enabled
        && !props.policy.inputLocked
        && activity.trayItems.length > 0;
    const geometry = React.useMemo(
        () => resolveDesktopPetOverlayGeometry(props.localSettings.petsCompanionSizeScale),
        [props.localSettings.petsCompanionSizeScale],
    );
    const window = expanded
        ? {
            width: geometry.expandedWindowWidth,
            height: geometry.expandedWindowHeight,
        }
        : {
            width: geometry.windowWidth,
            height: geometry.windowHeight,
        };

    return (
        <DesktopPetOverlayRuntime
            visible={visible}
            expanded={expanded}
            window={window}
            nativeMouseTrackingEnabled={nativeMouseTrackingEnabled}
            activity={activity}
            policy={props.policy}
        />
    );
}
