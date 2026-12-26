import * as React from 'react';
import { View } from 'react-native';

import type { SessionListViewItem } from '@/sync/domains/session/listing/sessionListViewData';
import { useThemeSkin } from '@/theme/skins/ThemeSkinContext';
import { useIsTablet } from '@/utils/platform/responsive';

type SessionExplorerEnds = Readonly<{ first: SessionListViewItem | undefined; last: SessionListViewItem | undefined }>;

const SessionExplorerEndsContext = React.createContext<SessionExplorerEnds>({ first: undefined, last: undefined });

/**
 * Tells the cells which row is the explorer's first and which its last. The list keeps what it drew for an item when others
 * come in before it, so a cell cannot go by the index it was drawn with.
 */
export function SessionExplorerEndsProvider(props: React.PropsWithChildren<Readonly<{ items: ReadonlyArray<SessionListViewItem> }>>) {
    const { items } = props;
    // The title is the first item, the first row the one after it.
    const first = items[1];
    const last = items[items.length - 1];
    const ends = React.useMemo(() => ({ first, last }), [first, last]);
    return <SessionExplorerEndsContext.Provider value={ends}>{props.children}</SessionExplorerEndsContext.Provider>;
}

/**
 * One cell of the explorer, with its piece of the box around it in a skin that has one: one cell is the title, the
 * others are the rows. The view around a cell stays in every skin, so a change of theme mounts no row again.
 */
export const SessionExplorerFrame = React.memo(function SessionExplorerFrame(props: Readonly<{
    item: SessionListViewItem;
    children?: React.ReactNode;
}>) {
    const { item } = props;
    const ends = React.useContext(SessionExplorerEndsContext);
    const explorer = useThemeSkin().sessionList?.explorer;
    const phone = !useIsTablet();
    const last = item === ends.last;
    if (item.type === 'header' && item.headerKind === 'explorer') {
        return (
            <View>
                {explorer?.titleLine && !last ? (
                    <View testID="session-explorer-frame-title" pointerEvents="none" style={[explorer.titleLine, phone ? explorer.titleLinePhone : null]} />
                ) : null}
                {props.children}
            </View>
        );
    }
    return (
        <View
            testID="session-explorer-frame-row"
            style={explorer ? [explorer.cell, item === ends.first ? explorer.firstCell : null, last ? explorer.lastCell : null] : null}
        >
            {props.children}
        </View>
    );
});
