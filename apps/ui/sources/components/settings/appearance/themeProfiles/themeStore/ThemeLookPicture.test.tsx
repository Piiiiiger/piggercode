import * as React from 'react';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { builtInThemeSkin } from '@/dev/testkit/fixtures/themeSkinFixtures';
import { getBuiltInThemeProfileDefinition } from '@/theme/profiles/builtInThemeProfiles';
import type { BuiltInThemeProfilePresetId } from '@/theme/profiles/themeProfileTypes';

import { ThemeLookPicture } from './ThemeLookPicture';
import type { ThemeStoreLook } from './themeStoreEntries';

type Paint = Readonly<{ borderColor?: string; borderTopColor?: string; backgroundColor?: string }>;

function builtIn(presetId: BuiltInThemeProfilePresetId): ThemeStoreLook {
    const { preferredMode, profile } = getBuiltInThemeProfileDefinition(presetId)!;
    return { mode: preferredMode, profile };
}

/** A theme without a skin, as an imported one. */
const PLAIN: ThemeStoreLook = {
    mode: 'dark',
    profile: {
        schemaVersion: 1,
        id: 'theme_plain',
        name: 'Plain',
        createdAt: '2026-12-26T00:00:00.000Z',
        updatedAt: '2026-12-26T00:00:00.000Z',
        base: { light: 'light', dark: 'dark' },
        assetAppearance: 'dark',
        overrides: { light: {}, dark: {} },
    },
};

/** Every colour the picture draws a line with, and every colour it fills something with. */
async function drawn({ mode, profile }: ThemeStoreLook): Promise<Readonly<{ lines: ReadonlySet<unknown>; fills: ReadonlySet<unknown> }>> {
    const screen = await renderScreen(<ThemeLookPicture mode={mode} profile={profile} />);
    const { StyleSheet } = await import('react-native-unistyles');
    const paints = screen.root.findAll((node) => typeof node.type === 'string').map((node) => (StyleSheet.flatten(node.props.style) ?? {}) as Paint);
    return {
        lines: new Set(paints.flatMap(({ borderColor, borderTopColor }) => [borderColor, borderTopColor].filter(Boolean))),
        fills: new Set(paints.flatMap(({ backgroundColor }) => backgroundColor ? [backgroundColor] : [])),
    };
}

describe('ThemeLookPicture', () => {
    it.each(['terminalDark', 'terminalLight'] as const)('shows the frames of %s, each in its colour', async (presetId) => {
        const { sessionList, window } = builtInThemeSkin(presetId);
        const { needsYou, working, projects } = sessionList!.sections;

        const { lines } = await drawn(builtIn(presetId));
        for (const color of [needsYou.color, working.color, projects.color, window!.page.frame!.borderColor]) expect(lines).toContain(color);
        expect((await drawn(PLAIN)).lines).not.toContain(needsYou.color);
    });

    it.each(['printDark', 'printLight'] as const)('shows %s as print: rules in the colour of the ink, the first one red', async (presetId) => {
        const { sessionList } = builtInThemeSkin(presetId);
        const { lines } = await drawn(builtIn(presetId));
        for (const id of ['needsYou', 'working'] as const) expect(lines).toContain(sessionList!.groups[id].rows.borderTopColor);
        expect((await drawn(PLAIN)).lines).not.toContain(sessionList!.groups.needsYou.rows.borderTopColor);
    });

    it.each([
        'floatingDark', 'floatingLight', 'pixelDark', 'pixelLight', 'boldDark', 'boldLight',
    ] as const)('shows %s on its ground, with its button and its cards', async (presetId) => {
        const { ground, sidebar, sessionList } = builtInThemeSkin(presetId);
        const card = sessionList!.groups.working.rows;

        const { fills, lines } = await drawn(builtIn(presetId));
        for (const color of [ground!.backgroundColor, sidebar!.newSession.row.backgroundColor, card.backgroundColor]) expect(fills).toContain(color);
        if (card.borderTopColor) expect(lines).toContain(card.borderTopColor);
        expect((await drawn(PLAIN)).fills).not.toContain(ground!.backgroundColor);
    });
});
