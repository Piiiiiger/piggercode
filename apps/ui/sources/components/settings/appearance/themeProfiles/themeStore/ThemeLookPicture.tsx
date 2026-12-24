import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { Theme } from '@/theme';
import { resolveThemeProfile } from '@/theme/profiles/resolveThemeProfile';
import type { ThemeStoreLook } from './themeStoreEntries';

type Colors = Theme['colors'];

/** Widths are percentages, so that the same picture fills a whole card or half of one. */
type Stroke = readonly [color: (colors: Colors) => string, width: number];

/** Sessions as the sidebar lists them: one that needs the user, the open one, a finished one and a quiet one. */
const SESSIONS: ReadonlyArray<Readonly<{ dot: Stroke[0]; name: Stroke; open?: boolean }>> = [
    { dot: (c) => c.state.warning.foreground, name: [(c) => c.text.primary, 62] },
    { dot: (c) => c.state.info.foreground, name: [(c) => c.text.primary, 48], open: true },
    { dot: (c) => c.state.success.foreground, name: [(c) => c.text.secondary, 56] },
    { dot: (c) => c.text.tertiary, name: [(c) => c.text.tertiary, 40] },
];

/** What a terminal prints: a prompt, a path, plain output, numbers, a changed line, more names and the next prompt. */
const TERMINAL_LINES: ReadonlyArray<Readonly<{ strokes: readonly Stroke[]; background?: (colors: Colors) => string }>> = [
    { strokes: [[(c) => c.ansi.green, 7], [(c) => c.text.primary, 48]] },
    { strokes: [[(c) => c.ansi.blue, 34], [(c) => c.text.secondary, 22]] },
    { strokes: [[(c) => c.text.secondary, 40], [(c) => c.ansi.yellow, 12]] },
    { strokes: [[(c) => c.diff.removed.foreground, 44]], background: (c) => c.diff.removed.background },
    { strokes: [[(c) => c.diff.added.foreground, 58]], background: (c) => c.diff.added.background },
    { strokes: [[(c) => c.ansi.magenta, 20], [(c) => c.ansi.cyan, 26], [(c) => c.ansi.red, 10]] },
    { strokes: [[(c) => c.ansi.green, 7], [(c) => c.text.primary, 3]] },
];

const Strokes = (props: Readonly<{ strokes: readonly Stroke[]; colors: Colors }>) => props.strokes.map(([color, width], index) => (
    <View key={index} style={[styles.stroke, { width: `${width}%`, backgroundColor: color(props.colors) }]} />
));

/** The app in one look of a theme, painted with that theme's own colors. Decorative: the card says everything in words. */
export const ThemeLookPicture = React.memo(function ThemeLookPicture({ mode, profile }: ThemeStoreLook) {
    const { colors } = React.useMemo(() => resolveThemeProfile({ mode, profile }), [mode, profile]);

    return (
        <View style={styles.app}>
            <View style={[styles.sidebar, { backgroundColor: colors.background.canvas }]}>
                {SESSIONS.map((session, index) => (
                    <View key={index} style={[styles.session, session.open ? { backgroundColor: colors.surface.selected } : null]}>
                        <View style={[styles.dot, { backgroundColor: session.dot(colors) }]} />
                        <Strokes strokes={[session.name]} colors={colors} />
                    </View>
                ))}
            </View>
            <View style={[styles.main, { backgroundColor: colors.surface.base, borderColor: colors.border.default }]}>
                <View style={[styles.titleBar, { borderColor: colors.border.default }]}>
                    <Strokes strokes={[[(c) => c.text.primary, 36]]} colors={colors} />
                    <View style={[styles.button, { backgroundColor: colors.button.primary.background }]} />
                </View>
                <View style={styles.terminal}>
                    {TERMINAL_LINES.map((line, index) => (
                        <View key={index} style={[styles.line, line.background ? { backgroundColor: line.background(colors) } : null]}>
                            <Strokes strokes={line.strokes} colors={colors} />
                        </View>
                    ))}
                </View>
            </View>
        </View>
    );
});

const styles = StyleSheet.create(() => ({
    app: {
        flex: 1,
        flexDirection: 'row',
        overflow: 'hidden',
    },
    sidebar: {
        width: '34%',
        paddingHorizontal: 4,
        paddingTop: 12,
        gap: 3,
    },
    session: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        padding: 4,
        borderRadius: 3,
    },
    dot: {
        width: 4,
        height: 4,
        borderRadius: 2,
    },
    main: {
        flex: 1,
        borderLeftWidth: 1,
    },
    titleBar: {
        height: 15,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: 7,
        borderBottomWidth: 1,
    },
    button: {
        width: 12,
        height: 6,
        borderRadius: 3,
    },
    terminal: {
        flex: 1,
        paddingTop: 5,
        overflow: 'hidden',
    },
    line: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        height: 11,
        paddingHorizontal: 7,
    },
    stroke: {
        height: 3,
        borderRadius: 2,
    },
}));
