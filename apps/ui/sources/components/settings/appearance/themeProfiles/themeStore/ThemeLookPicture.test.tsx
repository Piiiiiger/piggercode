import * as React from 'react';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { builtInThemeSkin } from '@/dev/testkit/fixtures/themeSkinFixtures';
import { getBuiltInThemeProfileDefinition } from '@/theme/profiles/builtInThemeProfiles';
import type { BuiltInThemeProfilePresetId } from '@/theme/profiles/themeProfileTypes';

import { ThemeLookPicture } from './ThemeLookPicture';

type Paint = Readonly<{ borderColor?: string; borderTopColor?: string; backgroundColor?: string }>;

/** Every colour the picture draws a line with, and every colour it fills something with. */
async function drawn(presetId: BuiltInThemeProfilePresetId): Promise<Readonly<{ lines: ReadonlySet<unknown>; fills: ReadonlySet<unknown> }>> {
    const { preferredMode, profile } = getBuiltInThemeProfileDefinition(presetId)!;
    const screen = await renderScreen(<ThemeLookPicture mode={preferredMode} profile={profile} />);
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

        const { lines } = await drawn(presetId);
        for (const color of [needsYou.color, working.color, projects.color, window!.page.frame!.borderColor]) expect(lines).toContain(color);
        expect((await drawn('calmDark')).lines).not.toContain(needsYou.color);
    });

    it.each(['printDark', 'printLight'] as const)('shows %s as print: rules in the colour of the ink, the first one red', async (presetId) => {
        const { sessionList } = builtInThemeSkin(presetId);
        const { lines } = await drawn(presetId);
        for (const id of ['needsYou', 'working'] as const) expect(lines).toContain(sessionList!.groups[id].rows.borderTopColor);
        expect((await drawn('calmDark')).lines).not.toContain(sessionList!.groups.needsYou.rows.borderTopColor);
    });

    it.each([
        'floatingDark', 'floatingLight', 'pixelDark', 'pixelLight', 'boldDark', 'boldLight',
    ] as const)('shows %s on its ground, with its button and its cards', async (presetId) => {
        const { ground, sidebar, sessionList } = builtInThemeSkin(presetId);
        const card = sessionList!.groups.working.rows;

        const { fills, lines } = await drawn(presetId);
        for (const color of [ground!.backgroundColor, sidebar!.newSession.row.backgroundColor, card.backgroundColor]) expect(fills).toContain(color);
        if (card.borderTopColor) expect(lines).toContain(card.borderTopColor);
        expect((await drawn('calmDark')).fills).not.toContain(ground!.backgroundColor);
    });
});
