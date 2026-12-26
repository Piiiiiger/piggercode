import * as React from 'react';

import { STANDARD_THEME_SKIN, type ThemeSkin, type ThemeSkinPage, type ThemeSkinSessionBar } from './themeSkin';

/** Outside a provider the app's own look applies. */
export const ThemeSkinContext = React.createContext<ThemeSkin>(STANDARD_THEME_SKIN);

export function useThemeSkin(): ThemeSkin {
    return React.useContext(ThemeSkinContext);
}

/** Around a page that stands beside the sidebar in a skin that frames it; null where a page fills its window. */
export const PageSkinContext = React.createContext<ThemeSkinPage | null>(null);

export function usePageSkin(): ThemeSkinPage | null {
    return React.useContext(PageSkinContext);
}

/** What a session's bar adds in the skin around it; null for nothing, and where a page fills its window. */
export function useSessionBarSkin(): ThemeSkinSessionBar | null {
    return usePageSkin()?.sessionBar ?? null;
}
