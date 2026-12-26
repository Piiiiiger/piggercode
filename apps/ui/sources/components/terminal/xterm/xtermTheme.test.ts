import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { darkTheme, lightTheme } from '@/theme';

import { buildXtermTheme } from './xtermTheme';

const ANSI_NAMES = [
    'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
    'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite',
] as const;

/** The 16 colors the installed xterm draws with when a theme names none, in the terminal's own order. */
function readInstalledXtermDefaults(): string[] {
    const packageRoot = path.dirname(createRequire(import.meta.url).resolve('@xterm/xterm/package.json'));
    const source = readFileSync(path.join(packageRoot, 'src/browser/services/ThemeService.ts'), 'utf8');
    const block = source.slice(source.indexOf('DEFAULT_ANSI_COLORS'), source.indexOf('// Fill in the remaining 240'));
    return [...block.matchAll(/css\.toColor\('(#[0-9a-f]{6})'\)/g)].map((match) => match[1]!);
}

describe('buildXtermTheme', () => {
    it("keeps xterm's own 16 colors in both base themes, so a theme that sets none looks as it always did", () => {
        const defaults = readInstalledXtermDefaults();

        expect(defaults).toHaveLength(16);
        for (const theme of [lightTheme, darkTheme]) {
            const xtermTheme = buildXtermTheme(theme.colors);
            expect(ANSI_NAMES.map((name) => xtermTheme[name])).toEqual(defaults);
        }
    });

    it('takes the page colors and the 16 terminal colors from the theme', () => {
        const ansi = Object.fromEntries(
            ANSI_NAMES.map((name, index) => [name, `#0000${index.toString(16).padStart(2, '0')}`]),
        ) as unknown as typeof darkTheme.colors.ansi;

        expect(buildXtermTheme({ ...darkTheme.colors, ansi })).toEqual({
            background: darkTheme.colors.surface.base,
            foreground: darkTheme.colors.text.primary,
            cursor: darkTheme.colors.text.primary,
            selectionBackground: darkTheme.colors.surface.selected,
            ...ansi,
        });
    });

    it("takes the terminal's own colors where a theme gives it some", () => {
        const terminalScreen = { background: '#141816', foreground: '#D5E0DB', cursor: '#7FD99A', selection: '#343438' };

        expect(buildXtermTheme({ ...lightTheme.colors, terminalScreen })).toMatchObject({
            background: '#141816',
            foreground: '#D5E0DB',
            cursor: '#7FD99A',
            selectionBackground: '#343438',
        });
    });
});
