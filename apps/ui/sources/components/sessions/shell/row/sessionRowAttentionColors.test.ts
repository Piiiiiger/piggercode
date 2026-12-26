import { describe, expect, it } from 'vitest';

import { builtInThemeSkin } from '@/dev/testkit/fixtures/themeSkinFixtures';
import { lightTheme } from '@/theme';
import { getBuiltInThemeProfileDefinition } from '@/theme/profiles/builtInThemeProfiles';
import { resolveThemeProfile } from '@/theme/profiles/resolveThemeProfile';
import {
    resolveSessionRowAttentionIndicatorColor,
    resolveSessionRowAttentionStateColor,
} from './sessionRowAttentionColors';

describe('resolveSessionRowAttentionIndicatorColor', () => {
    it('draws the standing marker in muted ink so it never competes with a real signal', () => {
        const standing = resolveSessionRowAttentionIndicatorColor({ indicator: 'standing', theme: lightTheme });

        // The same ink the row's status sentence takes, so the marker and its
        // copy read as one line instead of a signal with a caption.
        expect(standing).toBe(lightTheme.colors.text.secondary);
        expect(standing).toBe(resolveSessionRowAttentionStateColor('quiet', lightTheme));
        expect(standing).not.toBe(resolveSessionRowAttentionIndicatorColor({ indicator: 'unread', theme: lightTheme }));
        expect(standing).not.toBe(resolveSessionRowAttentionIndicatorColor({ indicator: 'action', theme: lightTheme }));
    });

    it('gives everything that waits for the user one colour, and a failure its own', () => {
        for (const indicator of ['permission', 'action', 'ready', 'unread'] as const) {
            expect(resolveSessionRowAttentionIndicatorColor({ indicator, theme: lightTheme })).toBe(lightTheme.colors.text.link);
        }
        for (const state of ['permission_required', 'action_required', 'ready', 'unread'] as const) {
            expect(resolveSessionRowAttentionStateColor(state, lightTheme)).toBe(lightTheme.colors.text.link);
        }
        expect(resolveSessionRowAttentionIndicatorColor({ indicator: 'failed', theme: lightTheme })).toBe(lightTheme.colors.state.danger.foreground);
    });

    it('gives running work the colour its group has in the theme', () => {
        const theme = resolveThemeProfile({ mode: 'dark', profile: getBuiltInThemeProfileDefinition('terminalDark')!.profile });
        const { color } = builtInThemeSkin('terminalDark').sessionList!.sections.working;

        expect(resolveSessionRowAttentionStateColor('working', theme)).toBe(color);
        expect(resolveSessionRowAttentionIndicatorColor({ indicator: 'working', theme })).toBe(color);
        expect(resolveSessionRowAttentionStateColor('working', lightTheme)).toBe(lightTheme.colors.state.info.foreground);
    });
});
