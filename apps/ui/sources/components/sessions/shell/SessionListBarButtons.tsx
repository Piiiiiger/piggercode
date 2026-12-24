import * as React from 'react';
import { Platform } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { IconAction, type IconActionProps } from '@/components/ui/buttons/IconAction';
import { Icon } from '@/components/ui/icons/Icon';
import { useLocalSettingMutable, useSetting } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { useSessionListSearch } from './sessionListSearchHost';

/**
 * What the bar above the session list offers for it: the switch between a folder's sessions and its
 * files, and the search. Both wait for a list to be on screen. The grouped list has no files.
 */
export const SessionListBarButtons = React.memo(function SessionListBarButtons(
    props: Pick<IconActionProps, 'size' | 'hitSlop'> & Readonly<{ glyphSize: number }>,
) {
    const { theme } = useUnistyles();
    const [mode, setMode] = useLocalSettingMutable('sessionListExplorerModeV1');
    const explorer = useSetting('sessionListLayoutV1') === 'explorer';
    const openSearch = useSessionListSearch();
    const files = mode === 'files';
    const tint = theme.colors.text.secondary;
    const button = { size: props.size, hitSlop: props.hitSlop, disabled: openSearch === null, tooltipPlacement: 'bottom' } as const;

    return (
        <>
            {explorer ? (
                <IconAction
                    {...button}
                    testID="session-list-files-toggle"
                    accessibilityLabel={t('sessionsList.explorerModeFiles')}
                    accessibilityState={{ selected: files }}
                    active={files}
                    onPress={() => setMode(files ? 'sessions' : 'files')}
                >
                    <Icon name="files" size={props.glyphSize} color={files ? theme.colors.text.primary : tint} />
                </IconAction>
            ) : null}
            <IconAction
                {...button}
                testID="session-list-search-open"
                accessibilityLabel={t('sessionsList.searchSessions')}
                onPress={(event) => {
                    // Escape gives the keyboard back to this button; on a phone there is nothing to give back.
                    const target = Platform.OS === 'web' ? event.currentTarget as unknown as { focus?: () => void } | null : null;
                    openSearch?.(() => target?.focus?.());
                }}
            >
                <Icon name="magnifying-glass" size={props.glyphSize} color={tint} />
            </IconAction>
        </>
    );
});
