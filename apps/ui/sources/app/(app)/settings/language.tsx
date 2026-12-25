import React from 'react';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { useSettingMutable } from '@/sync/domains/state/storage';
import { useUnistyles } from 'react-native-unistyles';
import { t, getLanguageNativeName, resolveDeviceLanguage, SUPPORTED_LANGUAGE_CODES, type SupportedLanguage } from '@/text';
import { Modal } from '@/modal';
import { sync } from '@/sync/sync';
import { useUpdates } from '@/hooks/inbox/useUpdates';
import { Icon } from '@/components/ui/icons/Icon';

type LanguageOption = 'auto' | SupportedLanguage;

interface LanguageItem {
    key: LanguageOption;
    title: string;
    subtitle?: string;
}

export default function LanguageSettingsScreen() {
    const { theme } = useUnistyles();
    const [preferredLanguage, setPreferredLanguage] = useSettingMutable('preferredLanguage');
    const { reloadApp } = useUpdates();

    // Current selection
    const currentSelection: LanguageOption = preferredLanguage === null ? 'auto' : 
                                           SUPPORTED_LANGUAGE_CODES.includes(preferredLanguage as SupportedLanguage) ? 
                                           preferredLanguage as SupportedLanguage : 'auto';

    // Language options - dynamically generated from supported languages
    const languageOptions: LanguageItem[] = [
        {
            key: 'auto',
            title: t('settingsLanguage.automatic'),
            subtitle: t('settingsLanguage.automaticSubtitle', { language: getLanguageNativeName(resolveDeviceLanguage()) }),
        },
        ...SUPPORTED_LANGUAGE_CODES.map(code => ({
            key: code,
            title: getLanguageNativeName(code)
        }))
    ];

    const handleLanguageChange = async (newLanguage: LanguageOption) => {
        if (newLanguage === currentSelection) {
            return; // No change
        }

        // Show confirmation modal
        const confirmed = await Modal.confirm(
            t('settingsLanguage.needsRestart'),
            t('settingsLanguage.needsRestartMessage'),
            { confirmText: t('settingsLanguage.restartNow') },
        );

        if (confirmed) {
            setPreferredLanguage(newLanguage === 'auto' ? null : newLanguage);
            // The settings write is debounced; persist it now so it survives the reload.
            sync.flushPendingSettingsNow();
            await reloadApp();
        }
    };

    return (
        <ItemList style={{ paddingTop: 0 }}>
            <ItemGroup 
                title={t('settingsLanguage.currentLanguage')} 
                footer={t('settingsLanguage.description')}
            >
                {languageOptions.map((option) => (
                    <Item
                        key={option.key}
                        title={option.title}
                        subtitle={option.subtitle}
                        icon={<Icon
                            name="translate"
                            size={29} 
                            color={theme.colors.accent.blue}
                        />}
                        rightElement={
                            currentSelection === option.key ? (
                                <Icon
                                    name="check"
                                    size={20} 
                                    color={theme.colors.accent.blue}
                                />
                            ) : null
                        }
                        onPress={() => handleLanguageChange(option.key)}
                        showChevron={false}
                    />
                ))}
            </ItemGroup>
        </ItemList>
    );
}
