import * as React from 'react';
import { View, type ViewStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useOptionalAuth } from '@/auth/context/AuthContext';
import {
    usePetCompanionActivityModel,
    usePetCompanionTrayDismissals,
    type PetCompanionActivityModel,
    type PetCompanionTrayItem,
} from '@/components/pets/activity';
import { DesktopPetOverlayContextActions } from '@/components/pets/desktop/actions/DesktopPetOverlayContextActions';
import { useDesktopPetOverlayActions } from '@/components/pets/desktop/actions/useDesktopPetOverlayActions';
import {
    type DesktopPetOverlayMeasurementElementResolver,
    type DesktopPetOverlayMeasuredLayout,
    type DesktopPetOverlayMeasuredRect,
    type DesktopPetOverlayNativeLayoutState,
    useDesktopPetOverlayMeasuredLayout,
} from '@/components/pets/desktop/layout/useDesktopPetOverlayMeasuredLayout';
import {
    normalizeDesktopPetOverlayFeatureState,
    resolveDesktopPetOverlayPolicy,
    shouldShowDesktopPetOverlay,
} from '@/components/pets/desktop/policy/resolveDesktopPetOverlayPolicy';
import { isDesktopPetOverlayWindowContext } from '@/components/pets/desktop/runtime/isDesktopPetOverlayWindowContext';
import { DesktopPetOverlayTray } from '@/components/pets/desktop/tray/DesktopPetOverlayTray';
import { PET_VELOCITY_SAMPLE_WINDOW_MS } from '@/components/pets/interaction/petPointerDragConfig';
import {
    type PetPointerDragEnd,
    type PetPointerDragMove,
    type PetPointerDragRelease,
    type PetPointerDragStart,
    usePetPointerDragSession,
} from '@/components/pets/interaction/usePetPointerDragSession';
import {
    PetCompanionSurface,
    type PetCompanionSurfaceContextMenuEvent,
} from '@/components/pets/render/PetCompanionSurface';
import { usePetSpriteHitMasks } from '@/components/pets/render/petSpriteHitMask';
import { usePetSpritesheetSourceResult } from '@/components/pets/render/usePetSpritesheetSource';
import { useAnnounceDesktopPetOverlayPetAvailability } from '@/components/pets/desktop/bridge/desktopPetOverlayPetAvailability';
import { useSelectedPetPackage } from '@/components/pets/source/useSelectedPetPackage';
import { ContextMenu, type ContextMenuItem } from '@/components/ui/forms/dropdown/ContextMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { useRuntimeActive } from '@/hooks/runtime/useRuntimeActive';
import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { storage, useLocalSettings, useSettings } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { isTauriDesktop } from '@/utils/platform/tauri';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { applyDesktopPetOverlayTransparentDocumentBackground } from './DesktopPetOverlayTransparentDocumentBackground';
import {
    applyDesktopPetOverlayDragDelta,
    endDesktopPetOverlayDragSession,
    getDesktopPetOverlayWindowState,
    listenDesktopPetOverlayCloseRequested,
    listenDesktopPetOverlayMenuBarModeChanged,
    listenDesktopPetOverlayNativeMouse,
    listenDesktopPetOverlayWindowState,
    popupDesktopPetOverlayContextMenu,
    releaseDesktopPetOverlayDragVelocity,
    showMainWindowFromDesktopPetOverlay,
    startDesktopPetOverlayDragSession,
    syncDesktopPetOverlayElementMetrics,
    syncDesktopPetOverlayState,
} from '../bridge/desktopPetOverlayBridge';
import {
    DESKTOP_PET_OVERLAY_CONTEXT_BOTTOM_GAP_PX,
    DESKTOP_PET_OVERLAY_CONTEXT_MASCOT_TOP_OVERLAP_PX,
    DESKTOP_PET_OVERLAY_EXPANDED_MASCOT_BOTTOM_INSET_PX,
    DESKTOP_PET_OVERLAY_EXPANDED_MASCOT_RIGHT_INSET_PX,
    DESKTOP_PET_OVERLAY_TRAY_GAP_PX,
    resolveDesktopPetOverlayGeometry,
} from '../desktopPetOverlayGeometry';

const CONTEXT_ACTION_SIZE_PX = 30;
const PET_TRAY_SESSION_ID_ATTRIBUTE = 'data-pet-tray-session-id';
const EMPTY_DESKTOP_PET_ACTIVITY: PetCompanionActivityModel = {
    state: 'idle',
    reason: 'idle',
    sessionId: null,
    trayItems: [],
};

export type DesktopPetOverlayRouteProps = Readonly<{
    activityModel?: PetCompanionActivityModel | null;
    activitySource?: 'local' | 'native';
    nativeLayoutState?: DesktopPetOverlayNativeLayoutState | null;
    measurementElementResolver?: DesktopPetOverlayMeasurementElementResolver;
    onMeasuredLayoutChange?: (layout: DesktopPetOverlayMeasuredLayout) => void;
}>;

function isPetCompanionActivityModel(value: unknown): value is PetCompanionActivityModel {
    if (!value || typeof value !== 'object') return false;
    const record = value as Partial<PetCompanionActivityModel>;
    return (
        typeof record.state === 'string'
        && typeof record.reason === 'string'
        && (typeof record.sessionId === 'string' || record.sessionId === null)
        && Array.isArray(record.trayItems)
    );
}

function rectStyle(rect: DesktopPetOverlayMeasuredRect): ViewStyle {
    return {
        position: 'absolute',
        left: rect.x,
        top: rect.y,
        width: rect.width,
        height: rect.height,
    };
}

function trayRectStyle(
    rect: DesktopPetOverlayMeasuredRect,
    layout: DesktopPetOverlayNativeLayoutState,
): ViewStyle {
    const baseStyle: ViewStyle = {
        position: 'absolute',
        left: rect.x,
        width: rect.width,
    };
    if (layout.placement === 'bottomStart' || layout.placement === 'bottomEnd') {
        return {
            ...baseStyle,
            top: rect.y,
        };
    }
    return {
        ...baseStyle,
        bottom: layout.window.height - rect.y - rect.height,
    };
}

function normalizeNativeLayoutRect(rect: unknown): DesktopPetOverlayMeasuredRect | null {
    if (!rect || typeof rect !== 'object') return null;
    const record = rect as Record<string, unknown>;
    const x = typeof record.x === 'number' ? record.x : record.left;
    const y = typeof record.y === 'number' ? record.y : record.top;
    if (
        typeof x !== 'number'
        || typeof y !== 'number'
        || typeof record.width !== 'number'
        || typeof record.height !== 'number'
    ) {
        return null;
    }
    return {
        x,
        y,
        width: record.width,
        height: record.height,
    };
}

function normalizeNativeLayoutState(layout: unknown): DesktopPetOverlayNativeLayoutState | null {
    if (!layout || typeof layout !== 'object') return null;
    const record = layout as Record<string, unknown>;
    const windowRecord = record.window;
    if (!windowRecord || typeof windowRecord !== 'object') return null;
    const windowSize = windowRecord as Record<string, unknown>;
    const mascot = normalizeNativeLayoutRect(record.mascot);
    const hasExplicitControls = record.controls !== null && record.controls !== undefined;
    const controls = hasExplicitControls ? normalizeNativeLayoutRect(record.controls) : null;
    if (
        typeof windowSize.width !== 'number'
        || typeof windowSize.height !== 'number'
        || !mascot
        || (hasExplicitControls && !controls)
    ) {
        return null;
    }
    return {
        placement: typeof record.placement === 'string' ? record.placement : undefined,
        window: {
            width: windowSize.width,
            height: windowSize.height,
        },
        mascot,
        tray: record.tray === null ? null : normalizeNativeLayoutRect(record.tray),
        controls,
    };
}

function resolveNativeHoveredTraySessionId(point: Readonly<{ x: number; y: number }>): string | null {
    const documentRef = globalThis.document;
    if (!documentRef || typeof documentRef.elementFromPoint !== 'function') return null;
    const element = documentRef.elementFromPoint(point.x, point.y);
    const trayItem = element?.closest?.(`[${PET_TRAY_SESSION_ID_ATTRIBUTE}]`);
    const sessionId = trayItem?.getAttribute?.(PET_TRAY_SESSION_ID_ATTRIBUTE)?.trim();
    return sessionId || null;
}

export function DesktopPetOverlayRoute(props: DesktopPetOverlayRouteProps = {}): React.ReactElement {
    const [petVisible, setPetVisible] = React.useState(false);
    React.useLayoutEffect(() => applyDesktopPetOverlayTransparentDocumentBackground(), []);
    return (
        <>
            <DesktopPetOverlayStandaloneRuntimeMount petUnavailable={!petVisible} />
            {props.activitySource === 'native' ? (
                <DesktopPetOverlayRouteWithNativeActivity
                    {...props}
                    onPetVisibleChange={setPetVisible}
                />
            ) : (
                <DesktopPetOverlayRouteWithLocalActivity
                    {...props}
                    onPetVisibleChange={setPetVisible}
                />
            )}
        </>
    );
}

function DesktopPetOverlayStandaloneRuntimeMount(props: Readonly<{
    petUnavailable: boolean;
}>): React.ReactElement | null {
    if (!isDesktopPetOverlayWindowContext()) {
        return null;
    }

    return <TauriDesktopPetOverlayStandaloneRuntime petUnavailable={props.petUnavailable} />;
}

function TauriDesktopPetOverlayStandaloneRuntime(props: Readonly<{
    petUnavailable: boolean;
}>): null {
    const optionalAuth = useOptionalAuth();
    const isAuthenticated = optionalAuth ? optionalAuth.isAuthenticated : true;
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
    const { dismissedTrayItemKeys } = usePetCompanionTrayDismissals();
    const activity = usePetCompanionActivityModel({ dismissedTrayItemKeys });
    const [menuBarSyncRevision, setMenuBarSyncRevision] = React.useState(0);

    React.useEffect(() => {
        let active = true;
        let unsubscribe: (() => void) | null = null;
        void listenDesktopPetOverlayMenuBarModeChanged((payload) => {
            if (!active || !payload?.active) return;
            setMenuBarSyncRevision((current) => current + 1);
        }).then((nextUnsubscribe) => {
            if (!active) {
                nextUnsubscribe();
                return;
            }
            unsubscribe = nextUnsubscribe;
        }).catch(() => undefined);

        return () => {
            active = false;
            unsubscribe?.();
        };
    }, []);

    const policy = React.useMemo(() => resolveDesktopPetOverlayPolicy({
        companionFeatureState,
        accountSettings: settings,
        localSettings,
    }), [companionFeatureState, localSettings, settings]);
    const geometry = React.useMemo(
        () => resolveDesktopPetOverlayGeometry(localSettings.petsCompanionSizeScale),
        [localSettings.petsCompanionSizeScale],
    );
    const needsSyncDecision =
        localSettings.petsSelectedPetOverride.kind === 'inherit'
        && settings.petsSelectedPetRef.kind === 'accountPet';
    const isSettling =
        isAuthenticated
        && (
            !isDataReady
            || companionFeatureState === 'unknown'
            || (
                needsSyncDecision
                && (
                    syncFeatureState === 'unknown'
                    || (syncFeatureState === 'enabled' && !accountPetsHydrated)
                )
            )
        );
    const effectiveEnabled =
        isAuthenticated
        && policy.enabled
        && selectedPetPackage.enabled
        && selectedPetPackage.source !== null;
    const inputLocked = effectiveEnabled
        ? (props.petUnavailable ? true : policy.inputLocked)
        : true;
    const visible = effectiveEnabled && shouldShowDesktopPetOverlay({ policy, activity });
    const expanded = effectiveEnabled && activity.trayItems.length > 0;
    const nativeMouseTrackingEnabled = visible && !inputLocked && expanded;
    const windowWidth = expanded ? geometry.expandedWindowWidth : geometry.windowWidth;
    const windowHeight = expanded ? geometry.expandedWindowHeight : geometry.windowHeight;
    const syncActivity = effectiveEnabled ? activity : EMPTY_DESKTOP_PET_ACTIVITY;

    React.useEffect(() => {
        if (isSettling) return;
        fireAndForget(syncDesktopPetOverlayState({
            visible,
            expanded,
            window: { width: windowWidth, height: windowHeight },
            nativeMouseTrackingEnabled,
            activity: syncActivity,
            policy: {
                enabled: effectiveEnabled,
                alwaysOnTop: policy.alwaysOnTop,
                inputLocked,
                anchor: policy.anchor,
            },
        }), {
            tag: 'DesktopPetOverlayRoute.standaloneSync',
        });
    }, [
        effectiveEnabled,
        expanded,
        inputLocked,
        isSettling,
        menuBarSyncRevision,
        nativeMouseTrackingEnabled,
        policy.alwaysOnTop,
        policy.anchor,
        syncActivity,
        visible,
        windowHeight,
        windowWidth,
    ]);

    return null;
}

type DesktopPetOverlayRouteBranchProps = DesktopPetOverlayRouteProps & Readonly<{
    onPetVisibleChange?: (visible: boolean) => void;
}>;

type DesktopPetOverlayRouteContentProps = DesktopPetOverlayRouteBranchProps & Readonly<{
    activity: PetCompanionActivityModel;
    onDismissTrayItem: (item: PetCompanionTrayItem) => void;
}>;

function readActivityFromWindowStatePayload(payload: unknown): PetCompanionActivityModel | null {
    if (!payload || typeof payload !== 'object') return null;
    const activity = (payload as { activity?: unknown }).activity;
    return isPetCompanionActivityModel(activity) ? activity : null;
}

function useNativeDesktopPetOverlayWindowState(): Readonly<{
    activity: PetCompanionActivityModel | null;
    layout: DesktopPetOverlayNativeLayoutState | null;
}> {
    const [activity, setActivity] = React.useState<PetCompanionActivityModel | null>(null);
    const [layout, setLayout] = React.useState<DesktopPetOverlayNativeLayoutState | null>(null);

    React.useEffect(() => {
        let active = true;
        let unsubscribe: (() => void) | null = null;
        const applyPayload = (payload: unknown) => {
            if (!active) return;
            setLayout(normalizeNativeLayoutState((payload as { layout?: unknown } | null)?.layout));
            const nextActivity = readActivityFromWindowStatePayload(payload);
            if (nextActivity) {
                setActivity(nextActivity);
            }
        };

        void getDesktopPetOverlayWindowState()
            .then(applyPayload)
            .catch(() => undefined);
        void listenDesktopPetOverlayWindowState(applyPayload)
            .then((nextUnsubscribe) => {
                if (!active) {
                    nextUnsubscribe();
                    return;
                }
                unsubscribe = nextUnsubscribe;
            })
            .catch(() => undefined);

        return () => {
            active = false;
            unsubscribe?.();
        };
    }, []);

    return { activity, layout };
}

function DesktopPetOverlayRouteWithNativeActivity(props: DesktopPetOverlayRouteBranchProps): React.ReactElement {
    const localSettings = useLocalSettings();
    const native = useNativeDesktopPetOverlayWindowState();
    const { dismissTrayItem } = usePetCompanionTrayDismissals();
    const geometry = React.useMemo(
        () => resolveDesktopPetOverlayGeometry(localSettings.petsCompanionSizeScale),
        [localSettings.petsCompanionSizeScale],
    );
    const activity = props.activityModel ?? native.activity;
    if (!activity) {
        return (
            <View
                pointerEvents="box-none"
                style={[
                    styles.root,
                    { width: geometry.windowWidth, height: geometry.windowHeight },
                ]}
                testID="desktop-pet-overlay-root"
            />
        );
    }

    return (
        <DesktopPetOverlayRouteContent
            {...props}
            nativeLayoutState={props.nativeLayoutState ?? native.layout}
            activity={activity}
            onDismissTrayItem={dismissTrayItem}
        />
    );
}

function DesktopPetOverlayRouteWithLocalActivity(props: DesktopPetOverlayRouteBranchProps): React.ReactElement {
    const { dismissedTrayItemKeys, dismissTrayItem } = usePetCompanionTrayDismissals();
    const localActivity = usePetCompanionActivityModel({ dismissedTrayItemKeys });
    const activity = props.activityModel ?? localActivity;
    return (
        <DesktopPetOverlayRouteContent
            {...props}
            activity={activity}
            onDismissTrayItem={dismissTrayItem}
        />
    );
}

function DesktopPetOverlayRouteContent(props: DesktopPetOverlayRouteContentProps): React.ReactElement {
    const { theme } = useUnistyles();
    const rootRef = React.useRef<View>(null);
    const onPetVisibleChange = props.onPetVisibleChange;
    const [mascotContextMenuOpen, setMascotContextMenuOpen] = React.useState(false);
    const [nativeLayoutState, setNativeLayoutState] = React.useState<DesktopPetOverlayNativeLayoutState | null>(
        () => props.nativeLayoutState ?? null,
    );
    React.useEffect(() => {
        if (props.nativeLayoutState !== undefined) {
            setNativeLayoutState(props.nativeLayoutState);
        }
    }, [props.nativeLayoutState]);
    React.useEffect(() => {
        if (props.nativeLayoutState !== undefined) return undefined;
        let active = true;
        let unsubscribe: (() => void) | null = null;
        void listenDesktopPetOverlayWindowState((payload) => {
            if (!active) return;
            setNativeLayoutState(normalizeNativeLayoutState((payload as { layout?: unknown }).layout));
        }).then((nextUnsubscribe) => {
            if (!active) {
                nextUnsubscribe();
                return;
            }
            unsubscribe = nextUnsubscribe;
        }).catch(() => undefined);

        return () => {
            active = false;
            unsubscribe?.();
        };
    }, [props.nativeLayoutState]);
    const selectedPetPackage = useSelectedPetPackage();
    const localSettings = useLocalSettings();
    const activity = props.activity;
    const reducedMotion = useReducedMotionPreference();
    const runtimeActive = useRuntimeActive();
    const [trayOpen, setTrayOpen] = React.useState(false);
    const [nativeHoveredSessionId, setNativeHoveredSessionId] = React.useState<string | null>(null);
    const trayItemCount = activity.trayItems.length;
    const actions = useDesktopPetOverlayActions();
    const tauriDesktop = isTauriDesktop();
    const spritesheet = usePetSpritesheetSourceResult(selectedPetPackage.source);
    // The pet, its press target and its tray show once the spritesheet has loaded: an invisible pet (still loading, or
    // failed) must not take presses. Until then the active owner keeps this window click-through.
    const petVisible = selectedPetPackage.enabled && selectedPetPackage.source !== null && spritesheet.source !== null;
    const spritesheetSource = spritesheet.source;
    const spriteHitMasks = usePetSpriteHitMasks(spritesheetSource);
    const activeMascotHitMask = spriteHitMasks?.byState[activity.state]?.mask ?? null;
    useAnnounceDesktopPetOverlayPetAvailability(!petVisible);
    React.useEffect(() => {
        onPetVisibleChange?.(petVisible);
    }, [onPetVisibleChange, petVisible]);
    React.useEffect(() => () => {
        onPetVisibleChange?.(false);
    }, [onPetVisibleChange]);
    React.useEffect(() => {
        if (!tauriDesktop) return undefined;
        let active = true;
        let unsubscribe: (() => void) | null = null;
        void listenDesktopPetOverlayCloseRequested(() => {
            if (!active) return;
            actions.tuck();
        }).then((nextUnsubscribe) => {
            if (!active) {
                nextUnsubscribe();
                return;
            }
            unsubscribe = nextUnsubscribe;
        }).catch(() => undefined);

        return () => {
            active = false;
            unsubscribe?.();
        };
    }, [actions, tauriDesktop]);
    const mascotContextMenuItems = React.useMemo<readonly ContextMenuItem[]>(() => [
        {
            id: 'tuck',
            title: t('settingsPets.overlayClosePetAction'),
            icon: <Icon name="x" size={16} color={theme.colors.text.secondary} />,
        },
    ], [theme.colors.text.secondary]);
    const handleMascotContextMenu = React.useCallback((event?: PetCompanionSurfaceContextMenuEvent) => {
        event?.preventDefault?.();
        event?.stopPropagation?.();
        if (isTauriDesktop()) {
            fireAndForget(
                popupDesktopPetOverlayContextMenu({
                    closeLabel: t('settingsPets.overlayClosePetAction'),
                }),
                { tag: 'DesktopPetOverlayRoute.popupContextMenu' },
            );
            return;
        }
        setMascotContextMenuOpen(true);
    }, []);
    const handleMascotContextMenuSelect = React.useCallback((itemId: string) => {
        setMascotContextMenuOpen(false);
        if (itemId === 'tuck') {
            actions.tuck();
        }
    }, [actions]);
    // Rust validates drag commands against an active pointer, so preserve IPC order across async Tauri invokes.
    const dragCommandQueueRef = React.useRef<Promise<void>>(Promise.resolve());
    const enqueueDragCommand = React.useCallback((command: () => Promise<void>) => {
        const queuedCommand = dragCommandQueueRef.current
            .catch(() => undefined)
            .then(command);
        dragCommandQueueRef.current = queuedCommand.catch(() => undefined);
    }, []);
    const geometry = React.useMemo(
        () => resolveDesktopPetOverlayGeometry(localSettings.petsCompanionSizeScale),
        [localSettings.petsCompanionSizeScale],
    );
    const handleDragStart = React.useCallback((start: PetPointerDragStart) => {
        enqueueDragCommand(() => startDesktopPetOverlayDragSession({
            pointerId: start.pointerId,
            screenX: start.screenX,
            screenY: start.screenY,
            startedAtMs: start.startedAtMs,
        }));
    }, [enqueueDragCommand]);
    const handleDragMove = React.useCallback((move: PetPointerDragMove) => {
        if (move.coordinateSpace !== 'screen') return;
        enqueueDragCommand(() => applyDesktopPetOverlayDragDelta({
            pointerId: move.pointerId,
            dx: move.deltaX,
            dy: move.deltaY,
            coordinateSpace: 'screen',
        }));
    }, [enqueueDragCommand]);
    const handleDragEnd = React.useCallback((end: PetPointerDragEnd) => {
        enqueueDragCommand(() => endDesktopPetOverlayDragSession({
            pointerId: end.pointerId,
            cancelled: end.cancelled,
            screenX: end.screenX,
            screenY: end.screenY,
        }));
    }, [enqueueDragCommand]);
    const handleDragRelease = React.useCallback((release: PetPointerDragRelease) => {
        enqueueDragCommand(() => releaseDesktopPetOverlayDragVelocity({
            pointerId: release.pointerId,
            vx: release.velocityX,
            vy: release.velocityY,
            sampleWindowMs: PET_VELOCITY_SAMPLE_WINDOW_MS,
        }));
    }, [enqueueDragCommand]);
    const handleActivate = React.useCallback(() => {
        void showMainWindowFromDesktopPetOverlay({ reason: 'mascot-click' });
    }, []);
    const drag = usePetPointerDragSession({
        coordinateSpace: 'screen',
        onDragStart: handleDragStart,
        onDragMove: handleDragMove,
        onDragEnd: handleDragEnd,
        onDragRelease: handleDragRelease,
        onActivate: handleActivate,
    });
    const hasTrayItems = petVisible && trayItemCount > 0;
    React.useEffect(() => {
        setTrayOpen((current) => {
            if (trayItemCount === 0) return false;
            return current || trayItemCount > 0;
        });
    }, [trayItemCount]);
    React.useEffect(() => {
        if (!hasTrayItems) {
            setNativeHoveredSessionId(null);
            return undefined;
        }
        let active = true;
        let unsubscribe: (() => void) | null = null;
        void listenDesktopPetOverlayNativeMouse((payload) => {
            if (!active) return;
            if (!payload.inside) {
                setNativeHoveredSessionId(null);
                return;
            }
            setNativeHoveredSessionId(resolveNativeHoveredTraySessionId(payload));
        }).then((nextUnsubscribe) => {
            if (!active) {
                nextUnsubscribe();
                return;
            }
            unsubscribe = nextUnsubscribe;
        }).catch(() => undefined);

        return () => {
            active = false;
            unsubscribe?.();
        };
    }, [hasTrayItems]);
    const invalidateNativeLayoutState = React.useCallback(() => {
        setNativeLayoutState(null);
    }, []);
    const trayVisible = hasTrayItems && trayOpen;
    const resolvedNativeLayoutState = nativeLayoutState && (!trayVisible || nativeLayoutState.tray)
        ? nativeLayoutState
        : null;
    const windowSize = React.useMemo(
        () => {
            if (resolvedNativeLayoutState) return resolvedNativeLayoutState.window;
            return hasTrayItems
                ? { width: geometry.expandedWindowWidth, height: geometry.expandedWindowHeight }
                : { width: geometry.spriteWidth, height: geometry.spriteHeight };
        },
        [
            geometry.expandedWindowHeight,
            geometry.expandedWindowWidth,
            geometry.spriteHeight,
            geometry.spriteWidth,
            hasTrayItems,
            resolvedNativeLayoutState,
        ],
    );
    const mascotStyle = resolvedNativeLayoutState
        ? rectStyle(resolvedNativeLayoutState.mascot)
        : [
            styles.state,
            {
                width: geometry.spriteWidth,
                height: geometry.spriteHeight,
            },
            hasTrayItems ? styles.stateExpanded : styles.stateCompact,
        ];
    const trayStyle = resolvedNativeLayoutState?.tray
        ? trayRectStyle(resolvedNativeLayoutState.tray, resolvedNativeLayoutState)
        : [
            styles.tray,
            {
                bottom:
                    geometry.spriteHeight
                    + DESKTOP_PET_OVERLAY_EXPANDED_MASCOT_BOTTOM_INSET_PX
                    + DESKTOP_PET_OVERLAY_TRAY_GAP_PX,
            },
        ];
    const contextActionsStyle = resolvedNativeLayoutState?.controls
        ? rectStyle({
            ...resolvedNativeLayoutState.controls,
            width: resolvedNativeLayoutState.controls.width || CONTEXT_ACTION_SIZE_PX,
            height: resolvedNativeLayoutState.controls.height || CONTEXT_ACTION_SIZE_PX,
        })
        : hasTrayItems
            ? [
                styles.contextExpanded,
                {
                    bottom:
                        geometry.spriteHeight
                        + DESKTOP_PET_OVERLAY_EXPANDED_MASCOT_BOTTOM_INSET_PX
                        + DESKTOP_PET_OVERLAY_CONTEXT_BOTTOM_GAP_PX
                        - DESKTOP_PET_OVERLAY_CONTEXT_MASCOT_TOP_OVERLAP_PX,
                },
            ]
            : styles.contextCompact;
    useDesktopPetOverlayMeasuredLayout({
        enabled: petVisible,
        trayVisible,
        hasTrayItems,
        geometry,
        windowSize,
        mascotHitMask: activeMascotHitMask,
        elementResolver: props.measurementElementResolver,
        onMeasuredLayoutChange: props.onMeasuredLayoutChange,
        onElementMetricsChange: (metrics) => {
            void syncDesktopPetOverlayElementMetrics(metrics);
        },
    });

    return (
        <View
            ref={rootRef}
            pointerEvents="box-none"
            style={[
                styles.root,
                { width: windowSize.width, height: windowSize.height },
            ]}
            testID="desktop-pet-overlay-root"
        >
            {petVisible ? (
                <PetCompanionSurface
                    state={drag.dragState ?? activity.state}
                    reducedMotion={reducedMotion}
                    active={runtimeActive}
                    stateStyle={mascotStyle}
                    hitboxTestID="desktop-pet-overlay-hitbox"
                    spriteTestID="desktop-pet-overlay-sprite"
                    spritesheetSource={spritesheetSource}
                    scale={geometry.scale}
                    dragTargetRef={drag.dragTargetRef}
                    pointerHandlers={drag.pointerHandlers}
                    accessibilityLabel={t('settingsPets.desktopOverlayTitle')}
                    onActivate={handleActivate}
                    onContextMenu={handleMascotContextMenu}
                    shouldSuppressPress={drag.shouldSuppressPress}
                />
            ) : null}
            {!tauriDesktop ? (
                <ContextMenu
                    anchorRef={rootRef}
                    open={mascotContextMenuOpen}
                    onOpenChange={setMascotContextMenuOpen}
                    items={mascotContextMenuItems}
                    onSelect={handleMascotContextMenuSelect}
                    closeOnSelect={true}
                />
            ) : null}
            {hasTrayItems ? (
                <DesktopPetOverlayTray
                    items={activity.trayItems}
                    open={trayOpen}
                    onOpenItem={actions.openTrayItem}
                    onDismissItem={props.onDismissTrayItem}
                    onQuickReply={actions.quickReply}
                    onInteractionLayoutChange={invalidateNativeLayoutState}
                    externalActiveSessionId={nativeHoveredSessionId}
                    style={trayStyle}
                />
            ) : null}
            {hasTrayItems ? (
                <DesktopPetOverlayContextActions
                    trayCount={trayItemCount}
                    trayOpen={trayOpen}
                    onTrayOpenChange={setTrayOpen}
                    onTuck={actions.tuck}
                    style={contextActionsStyle}
                />
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create({
    root: {
        backgroundColor: 'transparent',
        position: 'relative',
        overflow: 'hidden',
    },
    state: {
        position: 'absolute',
        alignItems: 'center',
        justifyContent: 'center',
    },
    stateCompact: {
        right: 0,
        bottom: 0,
    },
    stateExpanded: {
        right: DESKTOP_PET_OVERLAY_EXPANDED_MASCOT_RIGHT_INSET_PX,
        bottom: DESKTOP_PET_OVERLAY_EXPANDED_MASCOT_BOTTOM_INSET_PX,
    },
    tray: {
        position: 'absolute',
        right: DESKTOP_PET_OVERLAY_EXPANDED_MASCOT_RIGHT_INSET_PX,
    },
    contextCompact: {
        right: 14,
        top: 22,
    },
    contextExpanded: {
        right: DESKTOP_PET_OVERLAY_EXPANDED_MASCOT_RIGHT_INSET_PX,
    },
});
