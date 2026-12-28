import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { installNavigationCommonModuleMocks } from '@/components/ui/navigation/navigationTestHelpers';
import { findTestInstanceByTypeWithProps, renderScreen } from '@/dev/testkit';
import { flattenTestStyle } from '@/dev/testkit/harness/popoverHarness';
import { parseThemeColor, themeContrastRatio } from '@/theme/themeContrastMath';

const look = vi.hoisted(() => ({ theme: {} as unknown }));

installNavigationCommonModuleMocks({
    typography: () => vi.importActual('@/constants/Typography'),
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        const mock = await createUnistylesMock();
        // The look can change while the app runs, and the styles with it.
        const create = (input: unknown) => typeof input === 'function' ? new Proxy({}, { get: (_styles, name) => input(look.theme)[name] }) : input;
        return { ...mock, StyleSheet: { ...mock.StyleSheet, create } };
    },
});
const { builtInTheme } = await import('@/dev/testkit/fixtures/themeSkinFixtures');
const { BUILT_IN_THEME_PROFILES } = await import('@/theme/profiles/builtInThemeProfiles');
const { TabBadge } = await import('./TabBadge');

describe('TabBadge', () => {
    it.each(BUILT_IN_THEME_PROFILES)('has a count that can be read in $presetId', async ({ presetId }) => {
        look.theme = builtInTheme(presetId);
        for (const [tone, least] of [['alert', 4.5], ['neutral', 3]] as const) {
            const screen = await renderScreen(<TabBadge variant="count" tone={tone} value={2} testID="count" />);
            const badge = screen.findByTestId('count')!;
            const count = findTestInstanceByTypeWithProps(badge, 'Text', {})!;
            const ink = parseThemeColor(flattenTestStyle(count.props.style).color as string);
            const ground = parseThemeColor(flattenTestStyle(badge.props.style).backgroundColor as string);
            expect(themeContrastRatio(ink, ground), tone).toBeGreaterThanOrEqual(least);
        }
    });
});
