/**
 * The 16 standard colors a terminal's programs draw with. Both base themes use the ones xterm falls back to, so a theme
 * that sets none keeps the terminal it always had (`components/terminal/xterm/xtermTheme.test.ts` compares them with the
 * installed xterm). Imports nothing, so the Vitest theme can read it too.
 */
export const defaultAnsiColors = {
    black: '#2e3436',
    red: '#cc0000',
    green: '#4e9a06',
    yellow: '#c4a000',
    blue: '#3465a4',
    magenta: '#75507b',
    cyan: '#06989a',
    white: '#d3d7cf',
    brightBlack: '#555753',
    brightRed: '#ef2929',
    brightGreen: '#8ae234',
    brightYellow: '#fce94f',
    brightBlue: '#729fcf',
    brightMagenta: '#ad7fa8',
    brightCyan: '#34e2e2',
    brightWhite: '#eeeeec',
};
