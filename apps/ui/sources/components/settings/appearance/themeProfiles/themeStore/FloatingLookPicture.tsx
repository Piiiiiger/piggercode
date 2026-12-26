import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Strokes, TerminalLines, type LookPictureProps, type Stroke } from './lookPictureParts';

/** The sessions on one card: what is on each one's tile and how long its name is; the open one is lit. */
const RUNNING: ReadonlyArray<Readonly<{ tile: Stroke[0]; width: number; open?: boolean }>> = [
    { tile: (c) => c.text.primary, width: 58 },
    { tile: (c) => c.state.warning.foreground, width: 44, open: true },
];
const QUIET: readonly number[] = [50, 36, 44];

/** 「悬浮」 in small: light in a coloured room, the sessions on panes of glass and the page floating before it. */
export const FloatingLookPicture = ({ colors, skin }: LookPictureProps) => {
    const { groups, rows, selected } = skin.sessionList ?? {};
    const card = [styles.card, { backgroundColor: groups?.working.rows.backgroundColor, borderColor: groups?.working.rows.borderTopColor }];
    const page = skin.window?.page;
    return (
        <View style={[styles.app, skin.ground]}>
            <View style={styles.sidebar}>
                <View style={[styles.button, { backgroundColor: skin.sidebar?.newSession.row.backgroundColor }]}>
                    <Strokes strokes={[[(c) => c.button.primary.tint, 40]]} colors={colors} />
                </View>
                <View style={[styles.row, styles.call, rows?.needsYou.box, styles.callSize]}>
                    <View style={[styles.tile, { backgroundColor: colors.state.warning.foreground }]} />
                    <Strokes strokes={[[(c) => c.text.primary, 40]]} colors={colors} />
                    <View style={[styles.pill, { backgroundColor: colors.button.primary.background }]} />
                </View>
                <View style={card}>
                    {RUNNING.map(({ tile, width, open }, index) => (
                        <View key={index} style={[styles.row, open ? { backgroundColor: selected?.fill.backgroundColor } : null]}>
                            <View style={[styles.tile, { backgroundColor: tile(colors) }]} />
                            <Strokes strokes={[[(c) => c.text.primary, width]]} colors={colors} />
                        </View>
                    ))}
                </View>
                <View style={card}>
                    {QUIET.map((width, index) => (
                        <View key={index} style={styles.row}><Strokes strokes={[[(c) => c.text.secondary, width]]} colors={colors} /></View>
                    ))}
                </View>
            </View>
            <View style={[styles.page, { backgroundColor: colors.terminalScreen.background, boxShadow: page?.space.boxShadow }]}>
                <View style={[styles.bar, { backgroundColor: page?.sessionBar?.ground?.bar.backgroundColor ?? page?.bar.backgroundColor }]}>
                    <View style={[styles.tile, { backgroundColor: colors.state.warning.foreground }]} />
                    <Strokes strokes={[[(c) => page?.sessionBar?.ground?.title ?? c.text.primary, 40]]} colors={colors} />
                </View>
                <View style={styles.screen}><TerminalLines colors={colors} /></View>
            </View>
        </View>
    );
};

const styles = StyleSheet.create(() => ({
    app: {
        flex: 1,
        flexDirection: 'row',
        gap: 4,
        padding: 5,
        overflow: 'hidden',
    },
    sidebar: {
        width: '38%',
        gap: 4,
    },
    button: {
        height: 10,
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 5,
        borderRadius: 4,
    },
    card: {
        padding: 2,
        borderWidth: 1,
        borderRadius: 5,
    },
    row: {
        minHeight: 8,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 3,
        paddingHorizontal: 3,
        borderRadius: 3,
    },
    call: {
        height: 13,
    },
    // The one part taken over whole, for its gradient and its line.
    callSize: {
        minHeight: 13,
        paddingHorizontal: 5,
        borderRadius: 5,
    },
    tile: {
        width: 5,
        height: 5,
        borderRadius: 3,
    },
    pill: {
        width: 9,
        height: 5,
        marginLeft: 'auto',
        borderRadius: 3,
    },
    page: {
        flex: 1,
        borderRadius: 6,
        overflow: 'hidden',
    },
    bar: {
        height: 14,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingHorizontal: 6,
    },
    screen: {
        flex: 1,
        paddingTop: 4,
        overflow: 'hidden',
    },
}));
