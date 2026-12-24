import * as React from 'react';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useSetting, type SessionListViewItem } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { SessionListAgentPicker } from './explorer/SessionListAgentPicker';
import { useSessionListAgentPicker } from './explorer/useSessionListAgentPicker';

const stylesheet = StyleSheet.create(() => ({
    browseActionContainer: {
        marginTop: -4,
    },
    browseActionGroupSurface: {
        backgroundColor: 'transparent',
        boxShadow: 'none',
        shadowOpacity: 0,
        shadowRadius: 0,
        elevation: 0,
    },
}));

export type SessionsListStorageChromeProps = Readonly<{
    /** The list's sessions, for the agent picker; null while the list loads. */
    data: ReadonlyArray<SessionListViewItem> | null;
    /** Whether the list itself stands below, and not a note that it is empty. */
    listShown: boolean;
}>;

/**
 * What stands above the session list. The folder explorer has its agent picker in its own title row, so there it is
 * only for a list that is empty; the grouped list has its select box here. With no agent to offer (no sessions and no
 * machine online), the entry for opening provider sessions is a full row, so a new list still points somewhere useful.
 */
export const SessionsListStorageChrome = React.memo(function SessionsListStorageChrome(props: SessionsListStorageChromeProps) {
    const explorerLayout = useSetting('sessionListLayoutV1') !== 'list';
    if (explorerLayout && (props.listShown || props.data === null)) return null;
    return <SessionsListAgentBar data={props.data} />;
});

const SessionsListAgentBar = React.memo(function SessionsListAgentBar(props: Pick<SessionsListStorageChromeProps, 'data'>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const { onBrowse, picker } = useSessionListAgentPicker(props.data);
    if (picker) return <SessionListAgentPicker {...picker} />;
    if (!onBrowse) return null;
    return (
        <ItemGroup
            style={styles.browseActionContainer}
            containerStyle={styles.browseActionGroupSurface}
            constrainToContentWidth={false}
        >
            <Item
                testID="direct-sessions-browse-button"
                title={t('directSessions.browseOpenExisting')}
                subtitle={t('directSessions.browseActionSubtitle')}
                icon={<Icon name="folder-open" size={20} color={theme.colors.text.secondary} />}
                onPress={onBrowse}
            />
        </ItemGroup>
    );
});
