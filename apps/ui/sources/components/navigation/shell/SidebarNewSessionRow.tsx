import * as React from 'react';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useOpenNewSession } from '@/components/sessions/new/navigation/useOpenNewSession';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { PressableSurface } from '@/components/ui/interaction/PressableSurface';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useKeyboardShortcutHint } from '@/keyboard/KeyboardShortcutProvider';
import { t } from '@/text';
import { useThemeSkin } from '@/theme/skins/ThemeSkinContext';

/** Stays above the list while it scrolls. The key is shown only where it works. */
export const SidebarNewSessionRow = React.memo(function SidebarNewSessionRow() {
    const { theme } = useUnistyles();
    const openNewSession = useOpenNewSession();
    const shortcut = useKeyboardShortcutHint('session.new');
    const skin = useThemeSkin().sidebar?.newSession;
    return (
        <PressableSurface
            testID="nav-new-session"
            accessibilityLabel={t('sidebar.newSession')}
            onPress={openNewSession}
            hitSlop={{ top: 6, bottom: 6 }}
            focusRingRadius={6}
            focusRingPlacement="inside"
            fills={skin?.fills}
            style={[styles.row, skin?.row]}
        >
            <Icon name="plus" size={ICON_SIZE.sm} color={skin?.color ?? theme.colors.text.primary} />
            <Text style={[styles.label, skin?.label]} numberOfLines={1}>{t('sidebar.newSession')}</Text>
            {shortcut ? <Text style={[styles.shortcut, skin?.shortcut]} numberOfLines={1}>{shortcut}</Text> : null}
        </PressableSurface>
    );
});

const styles = StyleSheet.create((theme) => ({
    row: {
        flexShrink: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 9,
        height: 32,
        marginTop: 2,
        marginBottom: 6,
        marginHorizontal: 8,
        paddingHorizontal: 10,
        borderRadius: 6,
    },
    label: {
        flex: 1,
        minWidth: 0,
        fontSize: 13,
        lineHeight: 20,
        color: theme.colors.text.primary,
        ...Typography.default('semiBold'),
    },
    shortcut: {
        flexShrink: 0,
        fontSize: 12,
        lineHeight: 18,
        color: theme.colors.text.tertiary,
        ...Typography.default(),
    },
}));
