import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { PIG_COLORS, PIG_FACE } from '@/components/ui/pixelArt/pigPictures';
import { PixelArt } from '@/components/ui/pixelArt/PixelArt';
import type { ThemeSkinGroupId } from '@/theme/skins/themeSkin';
import { openFrame } from '@/theme/skins/skinStyles';

import { Strokes, TerminalLines, type LookPictureProps } from './lookPictureParts';

/** The groups of the sidebar with the widths of their sessions; the first running one is open. */
const GROUPS: ReadonlyArray<Readonly<{ id: ThemeSkinGroupId; rows: readonly number[]; open?: number }>> = [
    { id: 'needsYou', rows: [52] },
    { id: 'working', rows: [58, 44], open: 0 },
];

/** 「像素」 in small: frames with open corners, a coloured tag on each group, the open session in yellow and the pig. */
export const PixelLookPicture = ({ colors, skin }: LookPictureProps) => {
    const list = skin.sessionList;
    const frame = { boxShadow: openFrame(colors.border.surface, 1) };
    return (
        <View style={[styles.app, { backgroundColor: skin.ground?.backgroundColor }]}>
            <View style={styles.sidebar}>
                <View style={[styles.button, frame, { backgroundColor: skin.sidebar?.newSession.row.backgroundColor }]}>
                    <Strokes strokes={[[(c) => c.button.primary.tint, 46]]} colors={colors} />
                </View>
                {GROUPS.map(({ id, rows, open }) => (
                    <View key={id}>
                        <View style={[styles.tag, { backgroundColor: list?.sections[id].titleBox.backgroundColor }]} />
                        <View style={[styles.box, frame, { backgroundColor: list?.groups[id].rows.backgroundColor }]}>
                            {rows.map((width, row) => (
                                <View key={row} style={[styles.row, row === open ? { backgroundColor: list?.selected.fill.backgroundColor } : null]}>
                                    <Strokes strokes={[[(c) => (row === open ? list?.selected.ink : null) ?? c.text.primary, width]]} colors={colors} />
                                </View>
                            ))}
                        </View>
                    </View>
                ))}
                <View style={styles.pig}><PixelArt picture={PIG_FACE} colors={PIG_COLORS} dot={1.5} /></View>
            </View>
            <View style={[styles.page, frame, { backgroundColor: colors.terminalScreen.background }]}>
                <View style={[styles.bar, { backgroundColor: skin.window?.page.bar.backgroundColor }]}>
                    <Strokes strokes={[[(c) => c.text.primary, 44]]} colors={colors} />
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
        gap: 7,
        paddingTop: 7,
        paddingRight: 7,
        paddingBottom: 7,
        paddingLeft: 7,
        overflow: 'hidden',
    },
    sidebar: {
        width: '38%',
        gap: 5,
    },
    button: {
        height: 11,
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 4,
    },
    tag: {
        width: 18,
        height: 5,
        marginLeft: 3,
        marginBottom: 1,
    },
    box: {
        padding: 1,
    },
    row: {
        height: 8,
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 6,
    },
    pig: {
        marginTop: 'auto',
    },
    page: {
        flex: 1,
    },
    bar: {
        height: 14,
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 6,
    },
    screen: {
        flex: 1,
        paddingTop: 4,
        overflow: 'hidden',
    },
}));
