import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Strokes, TerminalLines, type LookPictureProps, type Stroke } from './lookPictureParts';

/** The groups of the sidebar with the widths of their sessions; the first running one is open. */
const GROUPS: ReadonlyArray<Readonly<{ color: Stroke[0]; rows: readonly number[]; open?: number }>> = [
    { color: (c) => c.text.link, rows: [62] },
    { color: (c) => c.state.success.foreground, rows: [66, 48], open: 0 },
    { color: (c) => c.state.info.foreground, rows: [34, 46, 40] },
];

/** 「终端」 in small: frames with their titles on the line, the open session as a filled line, keys at the bottom. */
export const TerminalLookPicture = ({ colors }: LookPictureProps) => {
    const ground = { backgroundColor: colors.background.canvas };
    const page: Stroke[0] = (c) => c.state.warning.foreground;
    return (
        <View style={[styles.app, ground]}>
            <View style={styles.window}>
                <View style={styles.sidebar}>
                    {GROUPS.map(({ color, rows, open }, group) => (
                        <View key={group} style={[styles.frame, styles.group, { borderColor: color(colors) }]}>
                            <View style={[styles.title, ground]}><Strokes strokes={[[color, 100]]} colors={colors} /></View>
                            {rows.map((width, row) => (
                                <View key={row} style={[styles.row, row === open ? { backgroundColor: colors.button.primary.background } : null]}>
                                    <Strokes strokes={[[(c) => row === open ? c.button.primary.tint : c.text.secondary, width]]} colors={colors} />
                                </View>
                            ))}
                        </View>
                    ))}
                </View>
                <View style={[styles.frame, styles.page, { borderColor: page(colors) }]}>
                    <View style={[styles.title, ground]}><Strokes strokes={[[page, 100]]} colors={colors} /></View>
                    <View style={[styles.screen, { backgroundColor: colors.terminalScreen.background }]}>
                        <TerminalLines colors={colors} />
                    </View>
                </View>
            </View>
            <View style={[styles.keys, { backgroundColor: colors.surface.selected }]}>
                <Strokes strokes={[[(c) => c.state.success.foreground, 5], [(c) => c.text.secondary, 12], [(c) => c.state.success.foreground, 5], [(c) => c.text.secondary, 9]]} colors={colors} />
            </View>
        </View>
    );
};

const styles = StyleSheet.create(() => ({
    app: {
        flex: 1,
        overflow: 'hidden',
    },
    window: {
        flex: 1,
        flexDirection: 'row',
        gap: 4,
        paddingTop: 6,
        paddingHorizontal: 4,
        paddingBottom: 4,
    },
    sidebar: {
        width: '36%',
        gap: 5,
    },
    frame: {
        borderWidth: 1,
    },
    group: {
        paddingTop: 4,
        paddingBottom: 2,
    },
    // On the line of its frame, which stops there.
    title: {
        position: 'absolute',
        top: -2,
        left: 3,
        width: 16,
        paddingHorizontal: 2,
    },
    row: {
        height: 7,
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 4,
    },
    page: {
        flex: 1,
    },
    screen: {
        flex: 1,
        marginTop: 3,
        paddingTop: 3,
        overflow: 'hidden',
    },
    keys: {
        height: 9,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingHorizontal: 5,
    },
}));
