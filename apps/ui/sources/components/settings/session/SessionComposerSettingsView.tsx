import * as React from 'react';
import { Platform, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { t } from '@/text';
import { useSettingMutable } from '@/sync/domains/state/storage';
import { Icon } from '@/components/ui/icons/Icon';

export const SessionComposerSettingsView = React.memo(function SessionComposerSettingsView() {
    const { theme } = useUnistyles();
    const popoverBoundaryRef = React.useRef<any>(null);
    const [agentInputEnterToSend, setAgentInputEnterToSend] = useSettingMutable('agentInputEnterToSend');
    const [agentInputEnterToSendNative, setAgentInputEnterToSendNative] = useSettingMutable('agentInputEnterToSendNative');
    const [agentInputHistoryScope, setAgentInputHistoryScope] = useSettingMutable('agentInputHistoryScope');
    const [agentInputActionBarLayout, setAgentInputActionBarLayout] = useSettingMutable('agentInputActionBarLayout');
    const [agentInputChipDensity, setAgentInputChipDensity] = useSettingMutable('agentInputChipDensity');
    const [composerSurfaceStyle, setComposerSurfaceStyle] = useSettingMutable('composerSurfaceStyle');
    const [newSessionDraftEntryMode, setNewSessionDraftEntryMode] = useSettingMutable('newSessionDraftEntryMode');
    const [openHistoryScopeMenu, setOpenHistoryScopeMenu] = React.useState(false);

    const enterToSendEnabled = Platform.OS === 'web' ? agentInputEnterToSend : agentInputEnterToSendNative;
    const setEnterToSendEnabled = Platform.OS === 'web' ? setAgentInputEnterToSend : setAgentInputEnterToSendNative;
    const enterToSendSubtitle = enterToSendEnabled
        ? Platform.OS === 'web'
            ? t('settingsFeatures.enterToSendEnabled')
            : t('settingsSession.inputBehavior.enterToSendEnabledNativeSubtitle')
        : t('settingsFeatures.enterToSendDisabled');
    const normalizedHistoryScope = agentInputHistoryScope === 'global' ? 'global' : 'perSession';
    const historyScopeOptions = [
        {
            id: 'perSession',
            title: t('settingsFeatures.historyScopePerSessionOption'),
            subtitle: t('settingsFeatures.historyScopePerSession'),
            iconName: 'repeat',
        },
        {
            id: 'global',
            title: t('settingsFeatures.historyScopeGlobalOption'),
            subtitle: t('settingsFeatures.historyScopeGlobal'),
            iconName: 'globe',
        },
    ] as const;

    return (
        <ItemList ref={popoverBoundaryRef} style={{ paddingTop: 0 }}>
            <ItemGroup
                title={t('settingsSession.newSessionDraftEntry.title')}
                footer={t('settingsSession.newSessionDraftEntry.footer')}
            >
                <Item
                    testID="settings-new-session-draft-entry-resume"
                    title={t('settingsSession.newSessionDraftEntry.resumeTitle')}
                    subtitle={t('settingsSession.newSessionDraftEntry.resumeSubtitle')}
                    icon={<Icon name="clock-counter-clockwise" size={29} color={theme.colors.accent.indigo} />}
                    rightElement={newSessionDraftEntryMode === 'resumePrevious'
                        ? <Icon name="check" size={20} color={theme.colors.accent.blue} />
                        : null}
                    onPress={() => setNewSessionDraftEntryMode('resumePrevious')}
                    showChevron={false}
                />
                <Item
                    testID="settings-new-session-draft-entry-fresh"
                    title={t('settingsSession.newSessionDraftEntry.freshTitle')}
                    subtitle={t('settingsSession.newSessionDraftEntry.freshSubtitle')}
                    icon={<Icon name="plus" size={29} color={theme.colors.accent.indigo} />}
                    rightElement={newSessionDraftEntryMode === 'alwaysFresh'
                        ? <Icon name="check" size={20} color={theme.colors.accent.blue} />
                        : null}
                    onPress={() => setNewSessionDraftEntryMode('alwaysFresh')}
                    showChevron={false}
                />
            </ItemGroup>

            <ItemGroup title={t('settingsSession.inputBehavior.title')} footer={t('settingsSession.inputBehavior.footer')}>
                <Item
                    title={t('settingsFeatures.enterToSend')}
                    subtitle={enterToSendSubtitle}
                    icon={<Icon name="arrow-elbow-down-right" size={29} color={theme.colors.accent.indigo} />}
                    rightElement={<Switch value={enterToSendEnabled} onValueChange={setEnterToSendEnabled} />}
                    showChevron={false}
                    onPress={() => setEnterToSendEnabled(!enterToSendEnabled)}
                />
                {Platform.OS === 'web' ? (
                    <DropdownMenu
                        open={openHistoryScopeMenu}
                        onOpenChange={setOpenHistoryScopeMenu}
                        variant="selectable"
                        search={false}
                        selectedId={normalizedHistoryScope as any}
                        showCategoryTitles={false}
                        matchTriggerWidth={true}
                        connectToTrigger={true}
                        rowKind="item"
                        popoverBoundaryRef={popoverBoundaryRef}
                        itemTrigger={{
                            title: t('settingsFeatures.historyScope'),
                            icon: <Icon name="clock" size={29} color={theme.colors.accent.blue} />,
                        }}
                        items={historyScopeOptions.map((opt) => ({
                            id: opt.id,
                            title: opt.title,
                            subtitle: opt.subtitle,
                            icon: (
                                <View style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
                                    <Icon name={opt.iconName as any} size={20} color={theme.colors.text.secondary} />
                                </View>
                            ),
                        }))}
                        onSelect={(id) => {
                            setAgentInputHistoryScope(id as any);
                            setOpenHistoryScopeMenu(false);
                        }}
                    />
                ) : null}
            </ItemGroup>

            <ItemGroup title={t('settingsSession.input.title')} footer={t('settingsSession.input.footer')}>
                <Item
                    title={t('settingsAppearance.agentInputActionBarLayout')}
                    subtitle={t('settingsAppearance.agentInputActionBarLayoutDescription')}
                    icon={<Icon name="list" size={29} color={theme.colors.accent.indigo} />}
                    detail={agentInputActionBarLayout === 'auto'
                        ? t('settingsAppearance.agentInputActionBarLayoutOptions.auto')
                        : agentInputActionBarLayout === 'wrap'
                            ? t('settingsAppearance.agentInputActionBarLayoutOptions.wrap')
                            : agentInputActionBarLayout === 'scroll'
                                ? t('settingsAppearance.agentInputActionBarLayoutOptions.scroll')
                                : t('settingsAppearance.agentInputActionBarLayoutOptions.collapsed')}
                    onPress={() => {
                        const order: Array<typeof agentInputActionBarLayout> = ['auto', 'wrap', 'scroll', 'collapsed'];
                        const idx = Math.max(0, order.indexOf(agentInputActionBarLayout));
                        setAgentInputActionBarLayout(order[(idx + 1) % order.length]!);
                    }}
                />
                <Item
                    title={t('settingsAppearance.agentInputChipDensity')}
                    subtitle={t('settingsAppearance.agentInputChipDensityDescription')}
                    icon={<Icon name="text-aa" size={29} color={theme.colors.accent.indigo} />}
                    detail={agentInputChipDensity === 'auto'
                        ? t('settingsAppearance.agentInputChipDensityOptions.auto')
                        : agentInputChipDensity === 'labels'
                            ? t('settingsAppearance.agentInputChipDensityOptions.labels')
                            : t('settingsAppearance.agentInputChipDensityOptions.icons')}
                    onPress={() => {
                        const order: Array<typeof agentInputChipDensity> = ['auto', 'labels', 'icons'];
                        const idx = Math.max(0, order.indexOf(agentInputChipDensity));
                        setAgentInputChipDensity(order[(idx + 1) % order.length]!);
                    }}
                />
                <Item
                    title={t('settingsAppearance.glass.composer')}
                    subtitle={t('settingsAppearance.glass.composerHint')}
                    icon={<Icon name="chat" size={29} color={theme.colors.accent.indigo} />}
                    rightElement={
                        <Switch
                            testID="settings-composer-glassSurface-switch"
                            value={composerSurfaceStyle === 'glass'}
                            onValueChange={(next) => setComposerSurfaceStyle(next ? 'glass' : 'standard')}
                        />
                    }
                    showChevron={false}
                />
            </ItemGroup>
        </ItemList>
    );
});

export default SessionComposerSettingsView;
