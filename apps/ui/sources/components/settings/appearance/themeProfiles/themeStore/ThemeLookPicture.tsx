import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { resolveThemeProfile } from '@/theme/profiles/resolveThemeProfile';
import { resolveThemeSkin } from '@/theme/skins/resolveThemeSkin';
import type { ThemeSkinId } from '@/theme/skins/themeSkinId';

import { BoldLookPicture } from './BoldLookPicture';
import { FloatingLookPicture } from './FloatingLookPicture';
import { Strokes, TerminalLines, type LookPictureProps, type Stroke } from './lookPictureParts';
import { PixelLookPicture } from './PixelLookPicture';
import { PrintLookPicture } from './PrintLookPicture';
import { TerminalLookPicture } from './TerminalLookPicture';
import type { ThemeStoreLook } from './themeStoreEntries';

/** Sessions as the sidebar lists them: one that needs the user, the open one, a finished one and a quiet one. */
const SESSIONS: ReadonlyArray<Readonly<{ dot: Stroke[0]; name: Stroke; open?: boolean }>> = [
    { dot: (c) => c.state.warning.foreground, name: [(c) => c.text.primary, 62] },
    { dot: (c) => c.state.info.foreground, name: [(c) => c.text.primary, 48], open: true },
    { dot: (c) => c.state.success.foreground, name: [(c) => c.text.secondary, 56] },
    { dot: (c) => c.text.tertiary, name: [(c) => c.text.tertiary, 40] },
];

const StandardLookPicture = ({ colors }: LookPictureProps) => (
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
                <TerminalLines colors={colors} />
            </View>
        </View>
    </View>
);

const LOOK_PICTURES: Readonly<Record<ThemeSkinId, React.ComponentType<LookPictureProps>>> = {
    standard: StandardLookPicture,
    terminal: TerminalLookPicture,
    floating: FloatingLookPicture,
    print: PrintLookPicture,
    pixel: PixelLookPicture,
    bold: BoldLookPicture,
};

/** The app in one look of a theme, painted with that theme's own colors. Decorative: the card says everything in words. */
export const ThemeLookPicture = React.memo(function ThemeLookPicture({ mode, profile }: ThemeStoreLook) {
    const theme = React.useMemo(() => resolveThemeProfile({ mode, profile }), [mode, profile]);
    const Picture = LOOK_PICTURES[theme.skin];
    return <Picture colors={theme.colors} skin={resolveThemeSkin(theme)} />;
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
}));
