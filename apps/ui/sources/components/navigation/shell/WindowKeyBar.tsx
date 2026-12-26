import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { PressableSurface } from '@/components/ui/interaction/PressableSurface';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useKeyboardCommand, useKeyboardShortcutHint } from '@/keyboard/KeyboardShortcutProvider';
import type { KeyboardCommandId } from '@/keyboard/types';
import { useSetting } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { useThemeSkin } from '@/theme/skins/ThemeSkinContext';

import { WindowHomeButton, WindowStatus } from './WindowStatus';

export const WINDOW_KEY_BAR_HEIGHT_PX = 28;

/**
 * The line under the whole window, in a skin that has one: the keys that work, then what the foot of the sidebar
 * shows elsewhere.
 */
export const WindowKeyBar = React.memo(function WindowKeyBar() {
    const safeArea = useChromeSafeAreaInsets();
    const skin = useThemeSkin().window?.keyBar;
    const commandPaletteEnabled = useSetting('commandPaletteEnabled');
    return (
        <View testID="window-key-bar" style={[styles.bar, { height: WINDOW_KEY_BAR_HEIGHT_PX + safeArea.bottom, paddingBottom: safeArea.bottom }, skin?.bar]}>
            <WindowHomeButton />
            <Key command="session.new" label={t('sidebar.newSession')} withoutKey />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.furtherKeys}>
                {commandPaletteEnabled ? <Key command="commandPalette.open" label={t('sidebar.keys.commandPalette')} /> : null}
                <Key command="session.visible.previous" label={t('sidebar.keys.previousSession')} />
                <Key command="session.visible.next" label={t('sidebar.keys.nextSession')} />
                <Key command="shortcutsHelp.open" label={t('sidebar.keys.shortcuts')} />
            </ScrollView>
            <WindowStatus connectionStyle={styles.connection} />
        </View>
    );
});

/** One command with its key. A command whose key is switched off is left out, unless the bar is its only place. */
const Key = React.memo(function Key(props: Readonly<{ command: KeyboardCommandId; label: string; withoutKey?: boolean }>) {
    const { command } = props;
    const skin = useThemeSkin().window?.keyBar;
    const hint = useKeyboardShortcutHint(command);
    const run = useKeyboardCommand();
    if (!hint && !props.withoutKey) return null;
    return (
        <PressableSurface
            testID={`window-key:${command}`}
            accessibilityLabel={props.label}
            onPress={() => { run(command); }}
            focusRingPlacement="inside"
            style={styles.item}
        >
            {hint ? <Text style={[styles.key, skin?.key]} numberOfLines={1}>{hint}</Text> : null}
            <Text style={[styles.label, skin?.label]} numberOfLines={1}>{props.label}</Text>
        </PressableSurface>
    );
});

const styles = StyleSheet.create((theme) => ({
    bar: {
        position: 'absolute',
        right: 0,
        bottom: 0,
        left: 0,
        flexDirection: 'row',
        alignItems: 'center',
        paddingLeft: 10,
        paddingRight: 10,
        backgroundColor: theme.colors.background.canvas,
    },
    /** Takes what the ends of the line leave: they stay whole in a narrow window. */
    furtherKeys: {
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 0,
        minWidth: 0,
        marginRight: 8,
    },
    item: {
        flexShrink: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 7,
        height: WINDOW_KEY_BAR_HEIGHT_PX,
        paddingHorizontal: 8,
    },
    key: {
        fontSize: 12.5,
        lineHeight: 18,
        color: theme.colors.text.primary,
        ...Typography.default('semiBold'),
    },
    label: {
        fontSize: 12.5,
        lineHeight: 18,
        color: theme.colors.text.secondary,
        ...Typography.default(),
    },
    connection: {
        flexGrow: 0,
        flexBasis: 'auto',
        justifyContent: 'flex-end',
    },
}));
