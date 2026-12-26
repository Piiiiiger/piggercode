import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { Theme } from '@/theme';
import type { ThemeSkin } from '@/theme/skins/themeSkin';

export type LookColors = Theme['colors'];

export type LookPictureProps = Readonly<{ colors: LookColors; skin: ThemeSkin }>;

/** Widths are percentages, so that the same picture fills a whole card or half of one. */
export type Stroke = readonly [color: (colors: LookColors) => string, width: number];

/** A theme whose terminal is not the page's ground writes on it in the terminal's own colors. */
const onScreen = (page: Stroke[0], screen: Stroke[0]): Stroke[0] => (c) => c.terminalScreen.background === c.surface.base ? page(c) : screen(c);
const QUIET = onScreen((c) => c.text.secondary, (c) => c.ansi.brightBlack);

/** What a terminal prints: a prompt, a path, plain output, numbers, a changed line, more names and the next prompt. */
const TERMINAL_LINES: ReadonlyArray<Readonly<{ strokes: readonly Stroke[]; background?: (colors: LookColors) => string }>> = [
    { strokes: [[(c) => c.ansi.green, 7], [(c) => c.terminalScreen.foreground, 48]] },
    { strokes: [[(c) => c.ansi.blue, 34], [QUIET, 22]] },
    { strokes: [[QUIET, 40], [(c) => c.ansi.yellow, 12]] },
    { strokes: [[onScreen((c) => c.diff.removed.foreground, (c) => c.ansi.red), 44]], background: (c) => c.diff.removed.background },
    { strokes: [[onScreen((c) => c.diff.added.foreground, (c) => c.ansi.green), 58]], background: (c) => c.diff.added.background },
    { strokes: [[(c) => c.ansi.magenta, 20], [(c) => c.ansi.cyan, 26], [(c) => c.ansi.red, 10]] },
    { strokes: [[(c) => c.ansi.green, 7], [(c) => c.terminalScreen.foreground, 3]] },
];

/** Lines of text, as short bars in the colors they would have. */
export const Strokes = (props: Readonly<{ strokes: readonly Stroke[]; colors: LookColors }>) => props.strokes.map(([color, width], index) => (
    <View key={index} style={[styles.stroke, { width: `${width}%`, backgroundColor: color(props.colors) }]} />
));

export const TerminalLines = (props: Readonly<{ colors: LookColors }>) => TERMINAL_LINES.map((line, index) => (
    <View key={index} style={[styles.line, line.background ? { backgroundColor: line.background(props.colors) } : null]}>
        <Strokes strokes={line.strokes} colors={props.colors} />
    </View>
));

const styles = StyleSheet.create(() => ({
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
