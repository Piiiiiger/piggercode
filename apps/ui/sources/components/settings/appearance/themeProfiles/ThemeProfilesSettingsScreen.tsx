import * as React from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useThemeSelection } from '@/components/settings/appearance/useThemeSelection';
import { Icon } from '@/components/ui/icons/Icon';
import type { ThemePreference } from '@/components/ui/layout/statusBarStyle';
import { Item } from '@/components/ui/lists/Item';
import type { ItemAction } from '@/components/ui/lists/itemActions';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SegmentedTabBar, type SegmentedTab } from '@/components/ui/navigation/SegmentedTabBar';
import { Modal } from '@/modal';
import { t } from '@/text';
import { createThemeProfileDraft } from '@/theme/profiles/createThemeProfileDraft';
import { THEME_PROFILE_MAX_PROFILES } from '@/theme/profiles/themeProfileConstants';
import { isThemeProfileActive } from '@/theme/profiles/themeProfilePersistence';
import {
    createThemeProfileId,
    nowThemeProfileTimestamp,
    removeThemeProfile,
    upsertThemeProfile,
} from './themeProfileScreenUtils';
import { ThemeStoreCard } from './themeStore/ThemeStoreCard';
import {
    buildBuiltInThemeStoreEntries,
    buildCustomThemeStoreEntries,
    resolveThemeStoreEntryUse,
    selectThemeStoreEntry,
    selectThemeStoreLook,
    type ThemeStoreEntry,
    type ThemeStoreLook,
} from './themeStore/themeStoreEntries';

const profileEditorRoute = (profileId: string) => ({
    pathname: '/settings/appearance/themes/[profileId]' as const,
    params: { profileId },
});

/** The theme store: every built-in theme and the user's own ones, as pictures of the app in that theme. */
export const ThemeProfilesSettingsScreen = React.memo(function ThemeProfilesSettingsScreen() {
    const { theme } = useUnistyles();
    const router = useRouter();
    const { selection, changeThemeSelection, setThemeProfiles } = useThemeSelection();
    const { themePreference, themeProfiles } = selection;
    const modeOnScreen = theme.dark ? 'dark' : 'light';
    const modeTabs = React.useMemo((): readonly SegmentedTab<ThemePreference>[] => [
        { id: 'light', label: t('settingsAppearance.themeOptions.light') },
        { id: 'dark', label: t('settingsAppearance.themeOptions.dark') },
        { id: 'adaptive', label: t('settingsAppearance.themeOptions.adaptive') },
    ], []);
    const builtInEntries = React.useMemo(() => buildBuiltInThemeStoreEntries(), []);
    const customEntries = React.useMemo(() => buildCustomThemeStoreEntries(themeProfiles.profiles), [themeProfiles.profiles]);
    const profileLimitReached = themeProfiles.profiles.length >= THEME_PROFILE_MAX_PROFILES;

    const selectMode = React.useCallback((nextThemePreference: ThemePreference) => {
        void changeThemeSelection((current) => ({ ...current, themePreference: nextThemePreference }));
    }, [changeThemeSelection]);

    const selectEntry = React.useCallback((entry: ThemeStoreEntry) => {
        void changeThemeSelection((current) => selectThemeStoreEntry(current, entry));
    }, [changeThemeSelection]);

    const selectLook = React.useCallback((look: ThemeStoreLook) => {
        void changeThemeSelection((current) => selectThemeStoreLook(current, look));
    }, [changeThemeSelection]);

    const duplicateProfile = (profileId: string) => {
        const source = themeProfiles.profiles.find((profile) => profile.id === profileId);
        if (!source) return;
        const copy = createThemeProfileDraft({
            id: createThemeProfileId(),
            name: t('settingsAppearance.themeProfiles.cloneName', { name: source.name }),
            now: nowThemeProfileTimestamp(),
            sourceProfile: source,
        });
        setThemeProfiles(upsertThemeProfile(themeProfiles, copy));
        router.push(profileEditorRoute(copy.id));
    };

    const deleteProfile = async (profileId: string) => {
        const confirmed = await Modal.confirm(
            t('settingsAppearance.themeProfiles.deleteProfile'),
            t('settingsAppearance.themeProfiles.deleteProfileSubtitle'),
            { confirmText: t('common.delete'), destructive: true },
        );
        if (!confirmed) return;
        void changeThemeSelection(
            (current) => ({ ...current, themeProfiles: removeThemeProfile(current.themeProfiles, profileId) }),
            { animate: isThemeProfileActive(themeProfiles, profileId) },
        );
    };

    const customActions = (profileId: string): ItemAction[] => [
        {
            id: `edit-${profileId}`,
            title: t('settingsAppearance.themeProfiles.editProfile'),
            icon: 'pencil-simple',
            inlineTestID: `settings-theme-edit-${profileId}`,
            onPress: () => router.push(profileEditorRoute(profileId)),
        },
        ...(profileLimitReached ? [] : [{
            id: `duplicate-${profileId}`,
            title: t('settingsAppearance.themeProfiles.duplicateTheme'),
            icon: 'copy',
            inlineTestID: `settings-theme-duplicate-${profileId}`,
            onPress: () => duplicateProfile(profileId),
        } satisfies ItemAction]),
        {
            id: `delete-${profileId}`,
            title: t('settingsAppearance.themeProfiles.deleteProfile'),
            icon: 'trash',
            destructive: true,
            inlineTestID: `settings-theme-delete-${profileId}`,
            onPress: () => { void deleteProfile(profileId); },
        },
    ];

    const renderCard = (entry: ThemeStoreEntry, actions?: ItemAction[]) => (
        <View key={entry.id} style={styles.cell}>
            <ThemeStoreCard
                entry={entry}
                use={resolveThemeStoreEntryUse(entry, selection, modeOnScreen)}
                onSelect={selectEntry}
                onSelectLook={selectLook}
                actions={actions}
            />
        </View>
    );

    return (
        <ItemList testID="settings-theme-profiles-screen" style={{ paddingTop: 0 }}>
            <ItemGroup containerStyle={styles.flatGroup}>
                <SegmentedTabBar
                    testIDPrefix="settings-theme-store-mode"
                    tabs={modeTabs}
                    activeTabId={themePreference}
                    onSelectTab={selectMode}
                />
            </ItemGroup>

            {customEntries.length > 0 ? (
                <ItemGroup
                    title={t('settingsAppearance.themeProfiles.customGroup')}
                    footer={t('settingsAppearance.themeProfiles.customFooter')}
                    containerStyle={styles.flatGroup}
                >
                    <CardGrid>{customEntries.map((entry) => renderCard(entry, customActions(entry.id)))}</CardGrid>
                </ItemGroup>
            ) : null}

            <ItemGroup
                title={t('settingsAppearance.themeProfiles.builtInGroup')}
                footer={t('settingsAppearance.themeProfiles.builtInFooter')}
                containerStyle={styles.flatGroup}
            >
                <CardGrid>{builtInEntries.map((entry) => renderCard(entry))}</CardGrid>
            </ItemGroup>

            <ItemGroup title={t('settingsAppearance.themeProfiles.actionsGroup')}>
                <Item
                    testID="settings-theme-profile-create"
                    title={t('settingsAppearance.themeProfiles.createProfile')}
                    subtitle={t('settingsAppearance.themeProfiles.createProfileSubtitle')}
                    icon={<Icon name="plus-circle" size={29} color={theme.colors.accent.blue} />}
                    onPress={() => router.push(profileEditorRoute('new'))}
                    disabled={profileLimitReached}
                />
                <Item
                    testID="settings-theme-profile-import"
                    title={t('settingsAppearance.themeProfiles.importProfile')}
                    subtitle={t('settingsAppearance.themeProfiles.importProfileSubtitle')}
                    icon={<Icon name="file-arrow-down" size={29} color={theme.colors.accent.green} />}
                    onPress={() => router.push('/settings/appearance/themes/import')}
                />
            </ItemGroup>
        </ItemList>
    );
});

/**
 * One to three equal columns, by the room there is, laid out without measuring. The two empty cells complete the last row,
 * so that its cards do not grow wider than the others.
 */
function CardGrid(props: Readonly<{ children: React.ReactNode }>) {
    return (
        <View style={styles.grid}>
            {props.children}
            <View style={styles.cell} />
            <View style={styles.cell} />
        </View>
    );
}

const styles = StyleSheet.create(() => ({
    /** The cards stand on the page itself instead of in one more card. */
    flatGroup: {
        backgroundColor: 'transparent',
        borderWidth: 0,
        borderTopWidth: 0,
        boxShadow: 'none',
        shadowOpacity: 0,
        elevation: 0,
    },
    grid: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 12,
    },
    cell: {
        flexGrow: 1,
        flexBasis: 150,
        minWidth: '30%',
    },
}));
