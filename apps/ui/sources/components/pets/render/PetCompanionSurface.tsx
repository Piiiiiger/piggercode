import * as React from 'react';
import {
    Platform,
    Pressable,
    type GestureResponderEvent,
    type PressableProps,
    type View,
    type StyleProp,
    type ViewStyle,
} from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import {
    type PetAnimationStateV1,
} from '@piggercode/protocol';
import type { ImageProps } from 'expo-image';

import {
    PET_TAP_REACTION_DURATION_MS,
} from '@/components/pets/animation/petAnimationPlaybackConfig';
import { resolvePetAnimationStateDurationMs } from '@/components/pets/animation/resolvePetAnimationTimeline';
import { PetCompanionState } from '@/components/pets/render/PetCompanionState';
import { PetSprite } from '@/components/pets/render/PetSprite';
import type { PetSpriteHitBounds } from '@/components/pets/render/petSpriteHitMask';
import { usePetAnimatedFrame } from '@/components/pets/render/usePetAnimatedFrame';

const PET_TAP_REACTION_STATE = 'jumping' satisfies PetAnimationStateV1;
const PET_AMBIENT_ACTION_STATES = ['waving', 'waiting'] as const satisfies readonly PetAnimationStateV1[];
const PET_AMBIENT_ACTION_MIN_DELAY_MS = 8_000;
const PET_AMBIENT_ACTION_MAX_DELAY_MS = 18_000;

export type PetCompanionSurfaceContextMenuEvent = Readonly<{
    preventDefault?: () => void;
    stopPropagation?: () => void;
}>;

export type PetCompanionSurfaceProps = Readonly<{
    state: PetAnimationStateV1;
    spritesheetSource?: ImageProps['source'];
    scale?: number;
    reducedMotion?: boolean;
    active?: boolean;
    stateStyle?: StyleProp<ViewStyle>;
    hitBounds?: PetSpriteHitBounds | null;
    spriteTestID: string;
    hitboxTestID: string;
    dragTargetRef?: React.Ref<View>;
    pointerHandlers?: Readonly<{
        onPointerDown?: (event: unknown) => void;
        onMouseDown?: (event: unknown) => void;
        onTouchStart?: (event: unknown) => void;
    }>;
    accessibilityLabel?: string;
    onActivate?: () => void | Promise<void>;
    onContextMenu?: (event?: PetCompanionSurfaceContextMenuEvent) => void;
    onLongPress?: () => void;
    shouldSuppressPress?: () => boolean;
}>;

function resolveAmbientActionDelayMs(): number {
    const spanMs = PET_AMBIENT_ACTION_MAX_DELAY_MS - PET_AMBIENT_ACTION_MIN_DELAY_MS;
    return PET_AMBIENT_ACTION_MIN_DELAY_MS + Math.floor(Math.random() * spanMs);
}

function resolveAmbientActionState(): PetAnimationStateV1 {
    const index = Math.min(
        PET_AMBIENT_ACTION_STATES.length - 1,
        Math.floor(Math.random() * PET_AMBIENT_ACTION_STATES.length),
    );
    return PET_AMBIENT_ACTION_STATES[index] ?? PET_AMBIENT_ACTION_STATES[0];
}

function escapeAttributeValue(value: string): string {
    return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function useWebMascotDomDragBinding(params: Readonly<{
    hitboxTestID: string;
    pointerHandlers: PetCompanionSurfaceProps['pointerHandlers'];
    onContextMenu?: (event: unknown) => void;
}>): void {
    React.useEffect(() => {
        if (Platform.OS !== 'web' || (!params.pointerHandlers && !params.onContextMenu)) return undefined;
        const documentRef = globalThis.document;
        if (!documentRef?.querySelector) return undefined;
        const escapedTestId = escapeAttributeValue(params.hitboxTestID);
        const element = documentRef.querySelector(
            `[data-testid="${escapedTestId}"], [data-test-id="${escapedTestId}"]`,
        );
        if (!element?.addEventListener) return undefined;

        const pointerDown = params.pointerHandlers?.onPointerDown;
        const mouseDown = params.pointerHandlers?.onMouseDown;
        const touchStart = params.pointerHandlers?.onTouchStart;
        const contextMenu = params.onContextMenu;
        if (pointerDown) element.addEventListener('pointerdown', pointerDown as EventListener);
        if (mouseDown) element.addEventListener('mousedown', mouseDown as EventListener);
        if (touchStart) element.addEventListener('touchstart', touchStart as EventListener);
        if (contextMenu) element.addEventListener('contextmenu', contextMenu as EventListener);

        return () => {
            if (pointerDown) element.removeEventListener('pointerdown', pointerDown as EventListener);
            if (mouseDown) element.removeEventListener('mousedown', mouseDown as EventListener);
            if (touchStart) element.removeEventListener('touchstart', touchStart as EventListener);
            if (contextMenu) element.removeEventListener('contextmenu', contextMenu as EventListener);
        };
    }, [params.hitboxTestID, params.onContextMenu, params.pointerHandlers]);
}

function useAmbientPetState(params: Readonly<{
    baseState: PetAnimationStateV1;
    reducedMotion: boolean;
}>): PetAnimationStateV1 | null {
    const [ambientState, setAmbientState] = React.useState<PetAnimationStateV1 | null>(null);
    const timeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

    React.useEffect(() => {
        const clearAmbientTimeout = () => {
            if (timeoutRef.current) {
                clearTimeout(timeoutRef.current);
                timeoutRef.current = null;
            }
        };
        clearAmbientTimeout();
        setAmbientState(null);

        if (params.reducedMotion || params.baseState !== 'idle') return clearAmbientTimeout;

        let cancelled = false;
        const scheduleNextAmbientAction = () => {
            timeoutRef.current = setTimeout(() => {
                if (cancelled) return;
                const nextState = resolveAmbientActionState();
                setAmbientState(nextState);
                timeoutRef.current = setTimeout(() => {
                    if (cancelled) return;
                    setAmbientState(null);
                    scheduleNextAmbientAction();
                }, resolvePetAnimationStateDurationMs(nextState));
            }, resolveAmbientActionDelayMs());
        };

        scheduleNextAmbientAction();

        return () => {
            cancelled = true;
            clearAmbientTimeout();
        };
    }, [params.baseState, params.reducedMotion]);

    return ambientState;
}

export function PetCompanionSurface(props: PetCompanionSurfaceProps): React.ReactElement {
    const shouldSuppressPress = props.shouldSuppressPress;
    const onActivate = props.onActivate;
    const onContextMenu = props.onContextMenu;
    const [reactionState, setReactionState] = React.useState<PetAnimationStateV1 | null>(null);
    const reactionTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const lastHandledContextMenuEventRef = React.useRef<unknown>(null);
    const reducedMotion = props.reducedMotion === true;
    const active = props.active !== false;
    const ambientState = useAmbientPetState({
        baseState: props.state,
        reducedMotion: reducedMotion || !active,
    });
    const effectiveState = reactionState ?? ambientState ?? props.state;
    const frame = usePetAnimatedFrame({
        state: effectiveState,
        reducedMotion,
        active,
    });
    const handleContextMenu = React.useCallback((event?: unknown) => {
        if (!onContextMenu) return;
        const record = event && typeof event === 'object' ? event as Record<string, unknown> : null;
        const underlyingEvent = record && 'nativeEvent' in record && record.nativeEvent
            ? record.nativeEvent
            : event;
        if (underlyingEvent && lastHandledContextMenuEventRef.current === underlyingEvent) {
            return;
        }
        lastHandledContextMenuEventRef.current = underlyingEvent ?? null;
        (record as PetCompanionSurfaceContextMenuEvent | null)?.preventDefault?.();
        (record as PetCompanionSurfaceContextMenuEvent | null)?.stopPropagation?.();
        onContextMenu(record as PetCompanionSurfaceContextMenuEvent | undefined);
    }, [onContextMenu]);
    const webPointerHandlers =
        Platform.OS === 'web'
            ? {
                ...(props.pointerHandlers
                    ? {
                        onPointerDown: props.pointerHandlers.onPointerDown,
                        onMouseDown: props.pointerHandlers.onMouseDown,
                        onTouchStart: props.pointerHandlers.onTouchStart,
                    }
                    : {}),
                ...(onContextMenu ? { onContextMenu: handleContextMenu } : {}),
            }
            : {};
    const hitboxDataProps = {
        dataSet: {
            petMascot: 'true',
            avatarMascot: 'true',
            avatarOverlayHitRegion: 'true',
            tauriDragRegion: 'true',
        },
        'data-pet-mascot': 'true',
        'data-avatar-mascot': 'true',
        'data-avatar-overlay-hit-region': 'true',
        'data-tauri-drag-region': 'true',
    } satisfies Partial<PressableProps> & Record<string, unknown>;
    useWebMascotDomDragBinding({
        hitboxTestID: props.hitboxTestID,
        pointerHandlers: props.pointerHandlers,
        onContextMenu: onContextMenu ? handleContextMenu : undefined,
    });

    React.useEffect(() => () => {
        if (reactionTimeoutRef.current) {
            clearTimeout(reactionTimeoutRef.current);
        }
    }, []);

    const triggerTapReaction = React.useCallback((event: GestureResponderEvent) => {
        const nativeEvent = (event as { nativeEvent?: { button?: unknown; ctrlKey?: unknown } } | null)?.nativeEvent;
        if ((typeof nativeEvent?.button === 'number' && nativeEvent.button !== 0) || nativeEvent?.ctrlKey === true) {
            event.preventDefault?.();
            event.stopPropagation?.();
            return;
        }
        if (shouldSuppressPress?.()) {
            event.preventDefault?.();
            event.stopPropagation?.();
            return;
        }
        if (props.state !== 'idle' && ambientState == null && reactionState == null) {
            event.preventDefault?.();
            event.stopPropagation?.();
            return;
        }
        if (reactionTimeoutRef.current) {
            clearTimeout(reactionTimeoutRef.current);
        }
        setReactionState(PET_TAP_REACTION_STATE);
        reactionTimeoutRef.current = setTimeout(() => {
            reactionTimeoutRef.current = null;
            setReactionState(null);
        }, PET_TAP_REACTION_DURATION_MS);
        void onActivate?.();
    }, [ambientState, onActivate, props.state, reactionState, shouldSuppressPress]);
    const onLongPress = props.onLongPress;
    const handleLongPress = React.useCallback(() => {
        if (!onLongPress || shouldSuppressPress?.()) return;
        onLongPress();
    }, [onLongPress, shouldSuppressPress]);

    const hitBounds = props.hitBounds;
    const hitboxBoundsStyle = React.useMemo<ViewStyle>(() => {
        if (!hitBounds) {
            return styles.hitboxFull;
        }
        return {
            position: 'absolute',
            left: `${hitBounds.leftRatio * 100}%`,
            top: `${hitBounds.topRatio * 100}%`,
            width: `${hitBounds.widthRatio * 100}%`,
            height: `${hitBounds.heightRatio * 100}%`,
        };
    }, [hitBounds]);

    return (
        <PetCompanionState state={effectiveState} style={props.stateStyle}>
            <PetSprite
                testID={props.spriteTestID}
                frame={frame}
                spritesheetSource={props.spritesheetSource}
                scale={props.scale}
            />
            <Pressable
                {...hitboxDataProps}
                {...webPointerHandlers}
                ref={props.dragTargetRef}
                testID={props.hitboxTestID}
                accessibilityRole="button"
                accessibilityLabel={props.accessibilityLabel}
                onPress={triggerTapReaction}
                onLongPress={onLongPress ? handleLongPress : undefined}
                style={[styles.hitbox, hitboxBoundsStyle]}
            />
        </PetCompanionState>
    );
}

const styles = StyleSheet.create({
    hitbox: {
        backgroundColor: 'transparent',
    } satisfies ViewStyle,
    hitboxFull: {
        position: 'absolute',
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    } satisfies ViewStyle,
});
