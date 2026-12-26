import type { ITheme } from '@xterm/xterm';

import type { Theme } from '@/theme';

/** The colors a terminal draws with, taken from the app theme; the desktop's and the phone's terminal both use this. */
export function buildXtermTheme(colors: Pick<Theme['colors'], 'ansi' | 'terminalScreen'>) {
    return {
        background: colors.terminalScreen.background,
        foreground: colors.terminalScreen.foreground,
        cursor: colors.terminalScreen.cursor,
        selectionBackground: colors.terminalScreen.selection,
        ...colors.ansi,
    } satisfies ITheme;
}

export type XtermTheme = ReturnType<typeof buildXtermTheme>;
