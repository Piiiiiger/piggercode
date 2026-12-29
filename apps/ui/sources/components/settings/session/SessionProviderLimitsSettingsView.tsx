import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { TextInput } from '@/components/ui/text/Text';
import { t } from '@/text';
import { useSettingMutable } from '@/sync/domains/state/storage';
import { Icon } from '@/components/ui/icons/Icon';

const SUBAGENT_LIMIT_CHOICES = [1, 2, 3, 5] as const;

export const SessionProviderLimitsSettingsView = React.memo(function SessionProviderLimitsSettingsView() {
    const { theme } = useUnistyles();
    const popoverBoundaryRef = React.useRef<any>(null);
    const [subagentLimit, setSubagentLimit] = useSettingMutable('sessionSubagentLimit');
    const [openSubagentLimitMenu, setOpenSubagentLimitMenu] = React.useState(false);
    const subagentLimitCounts = Array.from(new Set<number>([
        ...SUBAGENT_LIMIT_CHOICES,
        // A limit set elsewhere stays selectable.
        ...(typeof subagentLimit === 'number' && subagentLimit > 0 ? [subagentLimit] : []),
    ])).sort((left, right) => left - right);
    const subagentLimitOptions = [
        {
            id: 'unlimited',
            title: t('settingsSession.subagentLimit.unlimitedTitle'),
            subtitle: t('settingsSession.subagentLimit.unlimitedSubtitle'),
        },
        {
            id: '0',
            title: t('settingsSession.subagentLimit.offTitle'),
            subtitle: t('settingsSession.subagentLimit.offSubtitle'),
        },
        ...subagentLimitCounts.map((count) => ({
            id: String(count),
            title: t('settingsSession.subagentLimit.countTitle', { count }),
        })),
    ];
    const subagentLimitSelectedId = typeof subagentLimit === 'number' ? String(subagentLimit) : 'unlimited';
    const [usageLimitRecovery, setUsageLimitRecovery] = useSettingMutable('usageLimitRecoverySettingsV1');
    const [openResumePromptMenu, setOpenResumePromptMenu] = React.useState(false);
    const customResumePrompt = usageLimitRecovery.customResumePrompt ?? '';
    const [customResumePromptDraft, setCustomResumePromptDraft] = React.useState(customResumePrompt);
    React.useEffect(() => {
        setCustomResumePromptDraft(customResumePrompt);
    }, [customResumePrompt]);
    const commitCustomResumePromptDraft = () => {
        const { customResumePrompt: _previous, ...rest } = usageLimitRecovery;
        const written = customResumePromptDraft.trim();
        setUsageLimitRecovery({ ...rest, ...(written ? { customResumePrompt: written } : {}) });
    };
    const resumePromptOptions = [
        { id: 'standard', title: t('settingsSession.usageLimitRecovery.resumePromptStandardTitle'), subtitle: t('settingsSession.usageLimitRecovery.resumePromptStandardSubtitle') },
        { id: 'custom', title: t('settingsSession.usageLimitRecovery.resumePromptCustomTitle'), subtitle: t('settingsSession.usageLimitRecovery.resumePromptCustomSubtitle') },
        { id: 'off', title: t('settingsSession.usageLimitRecovery.resumePromptOffTitle'), subtitle: t('settingsSession.usageLimitRecovery.resumePromptOffSubtitle') },
    ];
    return (
        <ItemList ref={popoverBoundaryRef} style={{ paddingTop: 0 }}>
            <ItemGroup title={t('settingsSession.subagentLimit.title')} footer={t('settingsSession.subagentLimit.footer')}>
                <DropdownMenu
                    open={openSubagentLimitMenu}
                    onOpenChange={setOpenSubagentLimitMenu}
                    variant="selectable"
                    search={false}
                    selectedId={subagentLimitSelectedId}
                    showCategoryTitles={false}
                    matchTriggerWidth={true}
                    connectToTrigger={true}
                    rowKind="item"
                    popoverBoundaryRef={popoverBoundaryRef}
                    itemTrigger={{
                        title: t('settingsSession.subagentLimit.limitTitle'),
                        icon: <Icon name="robot" size={29} color={theme.colors.accent.indigo} />,
                        itemProps: { testID: 'settings-session-subagentLimit-trigger' },
                    }}
                    items={subagentLimitOptions}
                    onSelect={(id) => {
                        if (id === 'unlimited') {
                            setSubagentLimit(null);
                        } else {
                            const count = Number(id);
                            if (!Number.isInteger(count) || count < 0) return;
                            setSubagentLimit(count);
                        }
                        setOpenSubagentLimitMenu(false);
                    }}
                />
            </ItemGroup>

            <ItemGroup title={t('settingsSession.usageLimitRecovery.title')} footer={t('settingsSession.usageLimitRecovery.footer')}>
                <DropdownMenu
                    open={openResumePromptMenu}
                    onOpenChange={setOpenResumePromptMenu}
                    variant="selectable"
                    search={false}
                    selectedId={usageLimitRecovery.resumePromptMode}
                    showCategoryTitles={false}
                    matchTriggerWidth={true}
                    connectToTrigger={true}
                    rowKind="item"
                    popoverBoundaryRef={popoverBoundaryRef}
                    itemTrigger={{
                        title: t('settingsSession.usageLimitRecovery.resumePromptTitle'),
                        subtitle: usageLimitRecovery.resumePromptMode === 'off'
                            ? t('settingsSession.usageLimitRecovery.resumePromptOffSelectedSubtitle')
                            : usageLimitRecovery.resumePromptMode === 'custom'
                                ? t('settingsSession.usageLimitRecovery.resumePromptCustomSelectedSubtitle')
                                : t('settingsSession.usageLimitRecovery.resumePromptStandardSelectedSubtitle'),
                        icon: <Icon name="chat-circle-dots" size={29} color={theme.colors.accent.indigo} />,
                        showSelectedSubtitle: false,
                        itemProps: { testID: 'settings-session-usageLimitRecovery-resumePrompt-trigger' },
                    }}
                    items={resumePromptOptions}
                    onSelect={(id) => {
                        if (id !== 'standard' && id !== 'off' && id !== 'custom') return;
                        setUsageLimitRecovery({ ...usageLimitRecovery, resumePromptMode: id });
                        setOpenResumePromptMenu(false);
                    }}
                />
                {usageLimitRecovery.resumePromptMode === 'custom' ? (
                    <Item
                        testID="settings-session-usageLimitRecovery-customResumePrompt"
                        title={t('settingsSession.usageLimitRecovery.customResumePromptTitle')}
                        subtitle={(
                            <TextInput
                                testID="settings-session-usageLimitRecovery-customResumePrompt-input"
                                value={customResumePromptDraft}
                                onChangeText={setCustomResumePromptDraft}
                                onBlur={commitCustomResumePromptDraft}
                                onSubmitEditing={commitCustomResumePromptDraft}
                                placeholder={t('settingsSession.usageLimitRecovery.customResumePromptPlaceholder')}
                                placeholderTextColor={theme.colors.input.placeholder}
                                maxLength={2000}
                                style={{ color: theme.colors.input.text }}
                            />
                        )}
                        subtitleLines={0}
                        icon={<Icon name="pencil-simple" size={29} color={theme.colors.accent.indigo} />}
                        mode="info"
                        showChevron={false}
                    />
                ) : null}
            </ItemGroup>
        </ItemList>
    );
});

export default SessionProviderLimitsSettingsView;
