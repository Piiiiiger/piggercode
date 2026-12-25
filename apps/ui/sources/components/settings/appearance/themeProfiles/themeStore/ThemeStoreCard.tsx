import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { PressableSurface } from '@/components/ui/interaction/PressableSurface';
import type { ItemAction } from '@/components/ui/lists/itemActions';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { ThemeLookPicture } from './ThemeLookPicture';
import type { ThemeStoreEntry, ThemeStoreEntryUse, ThemeStoreLook } from './themeStoreEntries';

const CARD_RADIUS = 12;
const PICTURE_HEIGHT = 104;

const LOOK_TEXT_KEYS = {
    light: 'settingsAppearance.themeProfiles.looks.light',
    dark: 'settingsAppearance.themeProfiles.looks.dark',
} as const;

const USE_TEXT_KEYS = {
    now: 'settingsAppearance.themeProfiles.use.now',
    light: 'settingsAppearance.themeProfiles.use.light',
    dark: 'settingsAppearance.themeProfiles.use.dark',
} as const;

const USE_ICONS = { now: 'check-circle', light: 'sun', dark: 'moon' } as const;

/**
 * One theme of the store. The whole card puts the theme to use; a theme with two looks has a menu to use one of them
 * for its mode only, an own theme has its actions below.
 */
export const ThemeStoreCard = React.memo(function ThemeStoreCard(props: Readonly<{
    entry: ThemeStoreEntry;
    use: ThemeStoreEntryUse | null;
    onSelect: (entry: ThemeStoreEntry) => void;
    onSelectLook: (look: ThemeStoreLook) => void;
    actions?: ItemAction[];
}>) {
    const { theme } = useUnistyles();
    const { entry, use, onSelect, onSelectLook, actions } = props;
    const lookActions = entry.looks.length > 1
        ? entry.looks.map((look): ItemAction => ({
            id: `settings-theme-store-${entry.id}-${look.mode}`,
            title: t(USE_TEXT_KEYS[look.mode]),
            icon: USE_ICONS[look.mode],
            onPress: () => onSelectLook(look),
        }))
        : null;
    const looksText = entry.looks.length > 1
        ? t('settingsAppearance.themeProfiles.looks.both')
        : t(LOOK_TEXT_KEYS[entry.looks[0].mode]);
    const useText = use ? t(USE_TEXT_KEYS[use]) : null;
    const captionStyle = [styles.caption, use === 'now' ? styles.captionNow : null];

    return (
        <View style={[styles.card, use === 'now' ? styles.cardNow : null]}>
            <PressableSurface
                testID={`settings-theme-store-${entry.id}`}
                accessibilityLabel={[entry.name, looksText, useText].filter(Boolean).join(', ')}
                focusRingRadius={CARD_RADIUS}
                style={styles.select}
                onPress={() => onSelect(entry)}
            >
                <View style={styles.picture}>
                    {entry.looks.map((look) => <ThemeLookPicture key={look.mode} mode={look.mode} profile={look.profile} />)}
                </View>
                <View style={[styles.text, lookActions ? styles.textBesideMenu : null]}>
                    <Text style={styles.name} numberOfLines={1}>{entry.name}</Text>
                    <View style={styles.captionRow}>
                        {use ? (
                            <Icon name={USE_ICONS[use]} size={14} color={use === 'now' ? theme.colors.text.primary : theme.colors.text.secondary} />
                        ) : null}
                        <Text style={captionStyle} numberOfLines={1}>{useText ?? looksText}</Text>
                    </View>
                </View>
            </PressableSurface>
            {lookActions ? (
                <View style={styles.menu}>
                    <ItemRowActions
                        title={entry.name}
                        actions={lookActions}
                        compactThreshold={Number.POSITIVE_INFINITY}
                        overflowTriggerTestID={`settings-theme-store-more-${entry.id}`}
                        iconSize={18}
                    />
                </View>
            ) : null}
            {actions ? (
                <View style={styles.actions}>
                    <ItemRowActions
                        title={entry.name}
                        actions={actions}
                        compactActionIds={actions.map((action) => action.id)}
                        pinnedActionIds={actions.map((action) => action.id)}
                        iconSize={18}
                        gap={18}
                    />
                </View>
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    card: {
        borderWidth: 1,
        borderRadius: CARD_RADIUS,
        borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.base,
    },
    cardNow: {
        borderColor: theme.colors.text.primary,
    },
    select: {
        borderRadius: CARD_RADIUS - 1,
    },
    picture: {
        height: PICTURE_HEIGHT,
        flexDirection: 'row',
        overflow: 'hidden',
        borderTopLeftRadius: CARD_RADIUS - 1,
        borderTopRightRadius: CARD_RADIUS - 1,
        borderBottomWidth: 1,
        borderColor: theme.colors.border.default,
    },
    text: {
        gap: 2,
        paddingHorizontal: 12,
        paddingVertical: 10,
    },
    textBesideMenu: {
        paddingRight: 44,
    },
    menu: {
        position: 'absolute',
        top: PICTURE_HEIGHT,
        right: 12,
        bottom: 0,
        justifyContent: 'center',
    },
    name: {
        ...Typography.rowTitle(),
        color: theme.colors.text.primary,
    },
    captionRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
    },
    caption: {
        ...Typography.rowMeta(),
        flexShrink: 1,
        color: theme.colors.text.secondary,
    },
    captionNow: {
        color: theme.colors.text.primary,
    },
    actions: {
        flexDirection: 'row',
        justifyContent: 'flex-end',
        paddingHorizontal: 12,
        paddingBottom: 12,
    },
}));
