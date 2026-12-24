import type { ITheme } from '@xterm/xterm';

import type { Theme } from '@/theme';

/** The colors a terminal draws with, taken from the app theme; the desktop's and the phone's terminal both use this. */
export function buildXtermTheme(colors: Pick<Theme['colors'], 'ansi' | 'surface' | 'text'>) {
    return {
        background: colors.surface.base,
        foreground: colors.text.primary,
        cursor: colors.text.primary,
        selectionBackground: colors.surface.selected,
        ...colors.ansi,
    } satisfies ITheme;
}

export type XtermTheme = ReturnType<typeof buildXtermTheme>;
