import { describe, expect, it } from 'vitest';

import { darkTheme } from '@/theme';
import { getBuiltInThemeProfileDefinition } from '@/theme/profiles/builtInThemeProfiles';
import { resolveThemeProfile } from '@/theme/profiles/resolveThemeProfile';

import { resolveThemeSkin } from './resolveThemeSkin';
import { STANDARD_THEME_SKIN } from './themeSkin';

describe('resolveThemeSkin', () => {
    it('keeps its parts for as long as the theme is the same, though the theme hook wraps it anew on every render', () => {
        const { profile } = getBuiltInThemeProfileDefinition('terminalDark')!;
        const theme = resolveThemeProfile({ mode: 'dark', profile });
        const seen = () => resolveThemeSkin(new Proxy(theme, {}));

        const skin = seen();
        expect(seen()).toBe(skin);
        expect(resolveThemeSkin(resolveThemeProfile({ mode: 'light', profile: getBuiltInThemeProfileDefinition('terminalLight')!.profile }))).not.toBe(skin);
        expect(resolveThemeSkin(new Proxy(darkTheme, {}))).toBe(STANDARD_THEME_SKIN);
    });
});
