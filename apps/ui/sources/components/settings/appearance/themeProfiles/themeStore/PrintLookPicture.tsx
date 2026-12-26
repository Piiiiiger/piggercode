import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { ThemeSkinSectionId } from '@/theme/skins/themeSkin';

import { Strokes, TerminalLines, type LookPictureProps } from './lookPictureParts';

/** The groups of the sidebar with the widths of their sessions; the first running one is open. */
const GROUPS: ReadonlyArray<Readonly<{ id: Exclude<ThemeSkinSectionId, 'projects'>; rows: readonly number[]; open?: number }>> = [
    { id: 'needsYou', rows: [48] },
    { id: 'working', rows: [62, 46], open: 0 },
    { id: 'idle', rows: [40, 54] },
];

/** 「纸墨」 in small: a head between two rules, a rule under each title, a red seal, and the terminal set into the page. */
export const PrintLookPicture = ({ colors, skin }: LookPictureProps) => {
    const list = skin.sessionList;
    const ink = { borderColor: colors.border.strong };
    return (
        <View style={[styles.app, skin.ground]}>
            <View style={[styles.sidebar, { borderColor: colors.border.default }]}>
                <View style={[styles.masthead, ink]}><Strokes strokes={[[(c) => c.text.primary, 50]]} colors={colors} /></View>
                {GROUPS.map(({ id, rows, open }) => (
                    <View key={id} style={styles.group}>
                        <Strokes strokes={[[() => list?.sections[id].titleColor ?? colors.text.primary, 34]]} colors={colors} />
                        <View style={[styles.rows, { borderColor: list?.groups[id].rows.borderTopColor }]}>
                            {rows.map((width, row) => (
                                <View key={row} style={[styles.row, row === open ? { backgroundColor: list?.selected.fill.backgroundColor } : null]}>
                                    <Strokes strokes={[[(c) => c.text.secondary, width]]} colors={colors} />
                                    {id === 'needsYou' ? <View style={[styles.seal, { backgroundColor: colors.button.primary.background }]} /> : null}
                                </View>
                            ))}
                        </View>
                    </View>
                ))}
            </View>
            <View style={styles.page}>
                <View style={[styles.bar, ink]}><Strokes strokes={[[(c) => c.text.primary, 40]]} colors={colors} /></View>
                <View style={[styles.screen, ink, { backgroundColor: colors.terminalScreen.background }]}><TerminalLines colors={colors} /></View>
            </View>
        </View>
    );
};

const styles = StyleSheet.create(() => ({
    app: {
        flex: 1,
        flexDirection: 'row',
        overflow: 'hidden',
    },
    sidebar: {
        width: '40%',
        paddingTop: 6,
        paddingHorizontal: 5,
        gap: 5,
        borderRightWidth: 1,
    },
    masthead: {
        height: 12,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        borderTopWidth: 2,
        borderBottomWidth: 1,
    },
    group: {
        gap: 3,
    },
    rows: {
        paddingTop: 1,
        borderTopWidth: 1,
    },
    row: {
        height: 8,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: 2,
    },
    seal: {
        width: 9,
        height: 6,
        transform: [{ rotate: '-3deg' }],
    },
    page: {
        flex: 1,
        paddingHorizontal: 6,
        paddingBottom: 6,
    },
    bar: {
        height: 20,
        flexDirection: 'row',
        alignItems: 'center',
        marginBottom: 5,
        borderBottomWidth: 1,
    },
    screen: {
        flex: 1,
        paddingTop: 4,
        borderWidth: 1,
        overflow: 'hidden',
    },
}));
