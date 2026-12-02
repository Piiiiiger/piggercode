import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

const platformState = vi.hoisted(() => ({
    os: 'web',
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: {
            get OS() {
                return platformState.os;
            },
        },
    });
});

describe('PetCompanionSurface', () => {
    afterEach(() => {
        standardCleanup();
        platformState.os = 'web';
        vi.unstubAllGlobals();
    });

    it('binds web mouse drags directly to the mascot DOM target', async () => {
        const onMouseDown = vi.fn();
        const element = Object.assign(new EventTarget(), {
            closest: (selector: string) => selector.includes('data-pet-mascot') ? element : null,
        });
        vi.stubGlobal('document', {
            querySelector: (selector: string) =>
                selector.includes('pet-companion-hitbox') ? element : null,
        });
        const { PetCompanionSurface } = await import('./PetCompanionSurface');

        const screen = await renderScreen(
            <PetCompanionSurface
                state="idle"
                spriteTestID="pet-companion-sprite"
                hitboxTestID="pet-companion-hitbox"
                pointerHandlers={{ onMouseDown }}
            />,
        );

        expect(screen.findByTestId('pet-companion-hitbox')?.props['data-tauri-drag-region']).toBe('true');
        expect(screen.findByTestId('pet-companion-hitbox')?.props.dataSet).toEqual(expect.objectContaining({
            tauriDragRegion: 'true',
        }));

        element.dispatchEvent(Object.assign(new Event('mousedown'), { button: 0 }));

        expect(onMouseDown).toHaveBeenCalledTimes(1);
    });

    it('binds right-click context menu events to the mascot DOM target and deduplicates synthetic dispatch', async () => {
        const onContextMenu = vi.fn();
        const element = Object.assign(new EventTarget(), {
            closest: (selector: string) => selector.includes('data-pet-mascot') ? element : null,
        });
        vi.stubGlobal('document', {
            querySelector: (selector: string) =>
                selector.includes('pet-companion-hitbox') ? element : null,
        });
        const { PetCompanionSurface } = await import('./PetCompanionSurface');

        const screen = await renderScreen(
            <PetCompanionSurface
                state="idle"
                spriteTestID="pet-companion-sprite"
                hitboxTestID="pet-companion-hitbox"
                onContextMenu={onContextMenu}
            />,
        );

        const domEvent = new Event('contextmenu', { cancelable: true });
        element.dispatchEvent(domEvent);
        screen.findByTestId('pet-companion-hitbox')?.props.onContextMenu?.({
            nativeEvent: domEvent,
            preventDefault: vi.fn(),
            stopPropagation: vi.fn(),
        });

        expect(domEvent.defaultPrevented).toBe(true);
        expect(onContextMenu).toHaveBeenCalledTimes(1);
    });

    it('shrinks the web pressable hitbox to tight pet silhouette bounds while keeping the sprite unclipped', async () => {
        const { StyleSheet } = await import('react-native');
        const { PetCompanionSurface } = await import('./PetCompanionSurface');

        const screen = await renderScreen(
            <PetCompanionSurface
                state="idle"
                spriteTestID="pet-companion-sprite"
                hitboxTestID="pet-companion-hitbox"
                stateStyle={{ width: 100, height: 120 }}
                hitBounds={{
                    leftRatio: 0.2,
                    topRatio: 0.25,
                    widthRatio: 0.6,
                    heightRatio: 0.65,
                }}
            />,
        );

        expect(screen.findByTestId('pet-companion-state')?.props.pointerEvents).toBe('box-none');
        const hitboxStyle = StyleSheet.flatten(screen.findByTestId('pet-companion-hitbox')?.props.style);
        expect(hitboxStyle).toEqual(expect.objectContaining({
            position: 'absolute',
            left: '20%',
            top: '25%',
            width: '60%',
            height: '65%',
        }));
        const spriteStyle = StyleSheet.flatten(screen.findByTestId('pet-companion-sprite')?.props.style);
        expect(spriteStyle).toEqual(expect.objectContaining({
            width: 192,
            height: 208,
        }));
    });
});
