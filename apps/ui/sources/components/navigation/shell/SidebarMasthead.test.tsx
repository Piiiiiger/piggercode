import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { builtInThemeSkin } from '@/dev/testkit/fixtures/themeSkinFixtures';
import { setPreferredLanguageFromSettings } from '@/text';
import { STANDARD_THEME_SKIN } from '@/theme/skins/themeSkin';
import { ThemeSkinContext } from '@/theme/skins/ThemeSkinContext';

import { SidebarMasthead } from './SidebarMasthead';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const masthead = (skin = builtInThemeSkin('printDark')) => <ThemeSkinContext.Provider value={skin}><SidebarMasthead /></ThemeSkinContext.Provider>;

describe('SidebarMasthead', () => {
    beforeEach(() => {
        vi.useFakeTimers({ now: new Date(2026, 11, 26, 23, 58) });
    });

    afterEach(() => {
        setPreferredLanguageFromSettings(null);
        standardCleanup();
        vi.useRealTimers();
    });

    it('names the day in the language of the app, and the next one after midnight', async () => {
        setPreferredLanguageFromSettings('zh-Hans');
        const screen = await renderScreen(masthead());
        expect(screen.findByTestId('sidebar-masthead-day')?.props.children).toBe('12月26日星期六');

        await act(async () => { vi.advanceTimersByTime(3 * 60_000); });
        expect(screen.findByTestId('sidebar-masthead-day')?.props.children).toBe('12月27日星期日');

        setPreferredLanguageFromSettings('en');
        expect((await renderScreen(masthead())).findByTestId('sidebar-masthead-day')?.props.children).toBe('Sunday, December 27');
    });

    it('stands only in a skin that has one', async () => {
        expect((await renderScreen(masthead(STANDARD_THEME_SKIN))).findByTestId('sidebar-masthead')).toBeNull();
        expect((await renderScreen(masthead(builtInThemeSkin('boldDark')))).findByTestId('sidebar-masthead')).toBeNull();
    });
});
