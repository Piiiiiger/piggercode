import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Stack } from 'expo-router';

import { createOkFetchResponse, createRootLayoutFeaturesResponse, flushHookEffects, renderScreen } from '@/dev/testkit';

type ReactActEnvironmentGlobal = typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
};
(globalThis as ReactActEnvironmentGlobal).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock();
});

vi.mock('@/components/navigation/mobile/chrome/MobileBottomChromeHost', () => ({
    MobileBottomChromeHost: () => React.createElement('MobileBottomChromeHost'),
}));

vi.mock('@/auth/context/AuthContext', () => ({
    useAuth: () => ({ isAuthenticated: false }),
}));

vi.mock('@/auth/routing/authRouting', () => ({
    isPublicRouteForUnauthenticated: () => true,
}));

function stubRootLayoutFeaturesFetch() {
    const payload = createRootLayoutFeaturesResponse();
    const fetchMock: typeof fetch = (() => createOkFetchResponse(payload)) as unknown as typeof fetch;
    vi.stubGlobal('fetch', vi.fn(fetchMock));
}

async function renderRootLayout() {
    const { default: RootLayout } = await import('@/app/(app)/_layout');
    const screen = await renderScreen(<RootLayout />);
    await flushHookEffects({ cycles: 1, turns: 1 });
    return screen;
}

function getScreenNames(screen: Awaited<ReturnType<typeof renderScreen>>): string[] {
    return (screen.findAllByType(Stack.Screen) ?? [])
        .map((node) => node.props?.name)
        .filter((name): name is string => typeof name === 'string');
}

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('RootLayout', () => {
    it('registers only screens that have a page', async () => {
        vi.resetModules();
        stubRootLayoutFeaturesFetch();
        const pages = resolve(__dirname, '../../../app/(app)');
        const hasPage = (name: string) => [`${name}.tsx`, `${name}/index.tsx`, `${name}/_layout.tsx`]
            .some((file) => existsSync(join(pages, file)));

        const tree = await renderRootLayout();
        try {
            const screenNames = getScreenNames(tree);

            expect(screenNames).toContain('session/[id]/git');
            expect(screenNames.filter((name) => !hasPage(name))).toEqual([]);
        } finally {
            await tree?.unmount();
        }
    });

    it('has one host for the bottom bar of the phone layout', async () => {
        vi.resetModules();
        stubRootLayoutFeaturesFetch();

        const tree = await renderRootLayout();
        try {
            expect(tree.findAllByType('MobileBottomChromeHost' as never)).toHaveLength(1);
        } finally {
            await tree?.unmount();
        }
    });

    it('delegates settings child routes to the nested settings layout', async () => {
        vi.resetModules();
        stubRootLayoutFeaturesFetch();

        const tree = await renderRootLayout();
        try {
            const screenNames = getScreenNames(tree);

            expect(screenNames).toContain('settings');
            expect(screenNames).not.toContain('settings/machines/this-computer');
        } finally {
            await tree?.unmount();
        }
    });
});
