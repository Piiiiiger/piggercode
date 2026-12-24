import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { installNavigationCommonModuleMocks } from './navigationTestHelpers';
import { renderScreen } from '@/dev/testkit';
import { GLASS_PANEL_RIM_WIDTH } from '@/components/ui/glass/GlassPanel';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

installNavigationCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            View: ({ children, ...props }: any) => React.createElement('View', props, children),
        });
    },
});

vi.mock('expo-blur', () => ({
    BlurView: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) =>
        React.createElement('BlurView', props, children),
}));

vi.mock('@/components/ui/layout/layout', () => ({
    layout: { maxWidth: 960 },
}));

function styleObjects(style: unknown): Record<string, unknown>[] {
    const styles = Array.isArray(style) ? style.flat(Infinity) : [style];
    return styles.filter((value): value is Record<string, unknown> => Boolean(value) && typeof value === 'object');
}

function mergedStyle(style: unknown): Record<string, unknown> {
    return Object.assign({}, ...styleObjects(style));
}

describe('FloatingTabBarSurface', () => {
    it('keeps the bar as the positioner\'s direct child when no accessory is provided', async () => {
        const { FloatingTabBarSurface } = await import('./FloatingTabBarSurface');

        const screen = await renderScreen(
            <FloatingTabBarSurface bottomInset={0} testID="tab-bar-surface">
                {React.createElement('TabRow')}
            </FloatingTabBarSurface>,
        );

        // Every other bottom bar renders through this component, and the chrome host
        // publishes the measured height of whatever it renders. An extra layout layer
        // here would move five downstream consumers, so the default tree stays flat.
        const positioner = screen.tree.toJSON() as any;
        expect(positioner.children).toHaveLength(1);
        expect(positioner.children[0].children[0].props.testID).toBe('tab-bar-surface');
    });

    it('renders a trailing accessory as a sibling capsule beside the bar', async () => {
        const { FloatingTabBarSurface } = await import('./FloatingTabBarSurface');

        const screen = await renderScreen(
            <FloatingTabBarSurface
                bottomInset={0}
                testID="tab-bar-surface"
                trailingAccessory={{ size: 42, element: React.createElement('TrailingAccessory', { testID: 'trailing-accessory' }) }}
            >
                {React.createElement('TabRow')}
            </FloatingTabBarSurface>,
        );

        const accessory = screen.tree.findAllByType('TrailingAccessory' as never);
        expect(accessory).toHaveLength(1);
        expect(screen.tree.findAllByType('TabRow' as never)).toHaveLength(1);
    });

    it('keeps the bar clear of the accessory and leaves the height of the row to the bar', async () => {
        const { FloatingTabBarSurface } = await import('./FloatingTabBarSurface');

        const screen = await renderScreen(
            <FloatingTabBarSurface
                bottomInset={0}
                testID="tab-bar-surface"
                trailingAccessory={{ size: 42, element: React.createElement('TrailingAccessory', { testID: 'trailing-accessory' }) }}
            >
                {React.createElement('TabRow')}
            </FloatingTabBarSurface>,
        );

        // The chrome host publishes this row's height into `SessionCockpitChromeRegistry`, and list padding, composer
        // reservation and the selection action bar all read it back: the accessory is out of the row's flow.
        const box = screen.tree.findByType('TrailingAccessory' as never).parent!;
        expect(mergedStyle(box.props.style).position).toBe('absolute');

        // Its side of the row never gets narrower than the accessory in its glass; the other side gives way first.
        const side = mergedStyle(box.parent!.props.style);
        expect(side.flexShrink).toBe(0);
        expect(side.minWidth).toBeGreaterThan(42 + 2 * GLASS_PANEL_RIM_WIDTH);
        const [opposite] = box.parent!.parent!.children;
        expect(typeof opposite === 'object' && mergedStyle(opposite.props.style)).toMatchObject({
            flexGrow: side.flexGrow,
            flexBasis: side.flexBasis,
            flexShrink: 1,
        });
    });
});
