import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { ThemeSkinSectionId } from '@/theme/skins/themeSkin';

import { Strokes, TerminalLines, type LookPictureProps } from './lookPictureParts';

/** The groups of the sidebar with the widths of their sessions; the first running one is open. */
const GROUPS: ReadonlyArray<Readonly<{ id: Exclude<ThemeSkinSectionId, 'projects'>; rows: readonly number[]; open?: number }>> = [
    { id: 'needsYou', rows: [52] },
    { id: 'working', rows: [58, 44], open: 0 },
    { id: 'idle', rows: [46, 36] },
];

/** 「粗线」 in small: thick lines, a coloured tag on each group, a hard shadow under every block. */
export const BoldLookPicture = ({ colors, skin }: LookPictureProps) => {
    const list = skin.sessionList;
    const line = { borderColor: colors.border.surface };
    const page = skin.window?.page;
    const cast = colors.shadowLevels[1].shadowColor;
    return (
        <View style={[styles.app, skin.ground]}>
            <View style={styles.sidebar}>
                <View style={[styles.block, line, styles.button, { backgroundColor: skin.sidebar?.newSession.row.backgroundColor, boxShadow: `2px 2px 0 ${cast}` }]}>
                    <Strokes strokes={[[(c) => c.button.primary.tint, 46]]} colors={colors} />
                </View>
                {GROUPS.map(({ id, rows, open }) => (
                    <View key={id}>
                        <View style={[styles.block, line, styles.tag, { backgroundColor: list?.sections[id].color }]} />
                        <View style={[styles.block, line, { backgroundColor: list?.groups[id].rows.backgroundColor, boxShadow: `2px 2px 0 ${colors.border.surface}` }]}>
                            {rows.map((width, row) => (
                                <View key={row} style={[styles.row, row === open ? { backgroundColor: list?.selected.fill.backgroundColor } : null]}>
                                    <View style={[styles.tile, { backgroundColor: colors.state.warning.foreground }]} />
                                    <Strokes strokes={[[(c) => (row === open ? list?.selected.ink : null) ?? c.text.primary, width]]} colors={colors} />
                                </View>
                            ))}
                        </View>
                    </View>
                ))}
            </View>
            <View style={[styles.block, line, styles.page, { backgroundColor: colors.terminalScreen.background, boxShadow: `3px 3px 0 ${cast}` }]}>
                <View style={[styles.bar, line, { backgroundColor: page?.sessionBar?.ground?.bar.backgroundColor }]}>
                    <Strokes strokes={[[(c) => page?.sessionBar?.ground?.title ?? c.text.primary, 44]]} colors={colors} />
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
        gap: 6,
        paddingTop: 6,
        paddingRight: 8,
        paddingBottom: 8,
        paddingLeft: 5,
        overflow: 'hidden',
    },
    sidebar: {
        width: '38%',
        gap: 4,
    },
    block: {
        borderWidth: 1.5,
        borderRadius: 1,
    },
    button: {
        height: 12,
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 4,
    },
    tag: {
        width: 18,
        height: 6,
        borderBottomWidth: 0,
    },
    row: {
        height: 8,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 3,
        paddingHorizontal: 3,
    },
    tile: {
        width: 4,
        height: 4,
        borderRadius: 1,
    },
    page: {
        flex: 1,
    },
    bar: {
        height: 14,
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 6,
        borderBottomWidth: 1.5,
    },
    screen: {
        flex: 1,
        paddingTop: 4,
        overflow: 'hidden',
    },
}));
