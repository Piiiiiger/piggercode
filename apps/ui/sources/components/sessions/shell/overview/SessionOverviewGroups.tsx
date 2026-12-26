import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { MachineDisplayRenderable } from '@/sync/domains/machines/machineDisplayRenderable';
import type { SessionListViewItem } from '@/sync/domains/session/listing/sessionListViewData';
import { t } from '@/text';
import { useThemeSkin } from '@/theme/skins/ThemeSkinContext';
import { useIsTablet } from '@/utils/platform/responsive';

import { resolveSessionListRowModelAdjacency } from '../row/buildSessionListRowModels';
import { SessionListRowModelBoundary, type SessionListRowModelBoundaryProps } from '../row/SessionListRowModelBoundary';
import type { SessionListRowPresentationSettings } from '../row/sessionListRowModelTypes';
import { SessionListSectionHeader } from '../SessionListSectionHeader';
import {
    buildReachableDisplayRecord,
    buildSessionListReachabilityModels,
    createSessionListReachabilityModelsCache,
} from '../sessionListReachabilityModels';
import {
    buildSessionListSelectedItems,
    type SessionListSelectedItem,
    type SessionListSelectedSessionItem,
} from '../sessionListSelectedItems';
import { readSessionOverviewGroup, SESSION_OVERVIEW_GROUP_KEYS, SESSION_OVERVIEW_GROUPS, type SessionOverviewGroup } from './sessionOverviewGroupIds';
import { useHoldTreePlace } from './useHoldTreePlace';
import { useSessionOverviewGroups } from './useSessionOverviewGroups';

type SessionRow = Extract<SessionListViewItem, { type: 'session' }>;

/** Rows a group shows at first, and how many more each press on 「再显示 N 个」 adds. */
const ROWS_AT_FIRST = 5;
const ROWS_PER_PRESS = 20;

/** A group's row opens its own long-press menu: the same session's row in its folder must not open one too. */
const MENU_KEY_PREFIX = 'overview:';
const NO_ROW_KEYS: ReadonlySet<string> = new Set();
const NO_MOVE_ACTIONS = Object.freeze({});
const getNoMoveActions = () => NO_MOVE_ACTIONS;
const ignoreRowEvent = () => {};

const TITLE_KEYS = {
    needsYou: 'sessionsList.attentionSectionTitle',
    working: 'sessionsList.workingSectionTitle',
    idle: 'sessionsList.idleSectionTitle',
} as const satisfies Record<SessionOverviewGroup, string>;

const stylesheet = StyleSheet.create((theme) => ({
    more: {
        minHeight: 28,
        marginHorizontal: 8,
        // Under the titles: the row's padding, its mark and the gap after it.
        paddingLeft: 33,
        paddingRight: 10,
        justifyContent: 'center',
        borderRadius: 6,
    },
    morePhone: {
        minHeight: 44,
    },
    moreText: {
        fontSize: 12,
        lineHeight: 16,
        color: theme.colors.text.tertiary,
        ...Typography.default(),
    },
}));

export type SessionOverviewRowProps = Pick<
    SessionListRowModelBoundaryProps,
    | 'activeServerId'
    | 'dataActive'
    | 'folderViewEnabled'
    | 'getRowNativeContextMenuOpenChangeHandler'
    | 'getRowSetTagsHandler'
    | 'getRowTogglePinnedHandler'
    | 'nativeContextMenuSessionKey'
    | 'onDragCancel'
    | 'onDropResult'
    | 'overlayShared'
    | 'resolveDropResult'
    | 'rowStoreSubscriptionMode'
>;

/**
 * The groups above the folder tree: the sessions waiting for the user, the ones at work, and all the others: every
 * session the list holds, whichever agent it is showing. Each is its own list row, so what it says and
 * does is the list's; a press opens the session. They scroll with the list, and their titles fold them.
 */
export const SessionOverviewGroups = React.memo(function SessionOverviewGroups(props: Readonly<{
    candidateRows: ReadonlyArray<SessionRow>;
    collapsedKeys: Readonly<Record<string, boolean>>;
    machinesById: Readonly<Record<string, MachineDisplayRenderable>>;
    onToggleCollapsed: (groupKey: string) => void;
    pathname: string;
    rowProps: SessionOverviewRowProps;
    selectable: boolean;
    settings: SessionListRowPresentationSettings;
    workspaceLabelsV1: Readonly<Record<string, string>>;
}>) {
    const styles = stylesheet;
    const skin = useThemeSkin().sessionList;
    const phone = !useIsTablet();
    const rootRef = React.useRef<View>(null);
    useHoldTreePlace(rootRef);
    const { collapsedKeys, onToggleCollapsed, rowProps, settings } = props;
    // Ranked while folded too: a folded group still says how many it holds.
    const rows = useSessionOverviewGroups(props.candidateRows, {
        enabled: rowProps.dataActive,
        backgroundWorkAttentionMode: settings.backgroundWorkAttentionMode,
        attentionStandingPolicy: settings.attentionStandingPolicy,
    });
    const [rowLimits, setRowLimits] = React.useState<Partial<Record<SessionOverviewGroup, number>>>({});
    const shownRows = React.useMemo(() => SESSION_OVERVIEW_GROUPS.flatMap((group) => (
        collapsedKeys[SESSION_OVERVIEW_GROUP_KEYS[group]] ? [] : rows[group].slice(0, rowLimits[group] ?? ROWS_AT_FIRST)
    )), [collapsedKeys, rowLimits, rows]);

    // The open session's row is marked here as in its folder.
    const selectedRowsRef = React.useRef<ReadonlyArray<SessionListSelectedItem> | null>(null);
    const selectedRows = React.useMemo(() => buildSessionListSelectedItems({
        items: shownRows,
        pathname: props.pathname,
        selectable: props.selectable,
        previousItems: selectedRowsRef.current,
    }) ?? [], [props.pathname, props.selectable, shownRows]);
    selectedRowsRef.current = selectedRows;

    // A row here names its project itself: its folder may be closed, or its agent not the one the list shows.
    const reachabilityCacheRef = React.useRef(createSessionListReachabilityModelsCache());
    const reachabilityModels = React.useMemo(() => buildSessionListReachabilityModels({
        cache: reachabilityCacheRef.current,
        items: shownRows,
        machinesById: props.machinesById,
        workspaceLabelsV1: props.workspaceLabelsV1,
    }), [props.machinesById, props.workspaceLabelsV1, shownRows]);
    const rowSettings = React.useMemo<SessionListRowPresentationSettings>(() => ({
        ...settings,
        hasMultipleMachines: false,
        reachableSessionDisplayByKey: buildReachableDisplayRecord(reachabilityModels.reachableSessionDisplayByKey),
    }), [reachabilityModels, settings]);

    const { getRowNativeContextMenuOpenChangeHandler, nativeContextMenuSessionKey } = rowProps;
    const getMenuOpenChangeHandler = React.useCallback(
        (sessionKey: string) => getRowNativeContextMenuOpenChangeHandler(`${MENU_KEY_PREFIX}${sessionKey}`),
        [getRowNativeContextMenuOpenChangeHandler],
    );
    const menuSessionKey = nativeContextMenuSessionKey?.startsWith(MENU_KEY_PREFIX)
        ? nativeContextMenuSessionKey.slice(MENU_KEY_PREFIX.length)
        : null;

    return (
        <View ref={rootRef} testID="session-list-overview">
            {SESSION_OVERVIEW_GROUPS.map((group) => {
                const total = rows[group].length;
                if (total === 0) return null;
                const groupKey = SESSION_OVERVIEW_GROUP_KEYS[group];
                const collapsed = collapsedKeys[groupKey] === true;
                const groupRows = selectedRows.filter((item): item is SessionListSelectedSessionItem => (
                    item.type === 'session' && readSessionOverviewGroup(item) === group
                ));
                const hiddenCount = collapsed ? 0 : total - groupRows.length;
                const groupSkin = skin?.groups[group];
                return (
                    <View key={group} testID={`session-overview-group-${group}`} style={groupSkin?.around}>
                        <SessionListSectionHeader
                            testID={`session-overview-header-${group}`}
                            section={group}
                            title={t(TITLE_KEYS[group])}
                            count={total}
                            collapsed={collapsed}
                            onToggle={() => onToggleCollapsed(groupKey)}
                        />
                        <View
                            testID={`session-overview-frame-${group}`}
                            style={groupSkin ? [groupSkin.rows, phone ? groupSkin.rowsPhone : null, collapsed ? groupSkin.rowsFolded : null] : null}
                        >
                            {groupRows.map((item, index) => (
                                <SessionListRowModelBoundary
                                    key={`${item.serverId ?? ''}:${item.session.id}`}
                                    {...rowProps}
                                    adjacency={resolveSessionListRowModelAdjacency(groupRows, index)}
                                    dataIndex={index}
                                    // These rows do not drag, drop, move or join a selection.
                                    dragEnabled={false}
                                    draggingSessionKey={null}
                                    folderActionsEnabled={false}
                                    getRowMoveActionHandlers={getNoMoveActions}
                                    getRowNativeContextMenuOpenChangeHandler={getMenuOpenChangeHandler}
                                    groupKey={groupKey}
                                    item={item}
                                    nativeContextMenuSessionKey={menuSessionKey}
                                    onDragStart={ignoreRowEvent}
                                    onRegisterTreeRowBounds={ignoreRowEvent}
                                    onUnregisterTreeRowBounds={ignoreRowEvent}
                                    prioritySessionRowKeys={NO_ROW_KEYS}
                                    rowStoreSubscriptionEnabled
                                    selectionDisabled
                                    settings={rowSettings}
                                    viewableSessionRowKeys={null}
                                />
                            ))}
                            {hiddenCount > 0 ? (
                                <Pressable
                                    testID={`session-overview-more-${group}`}
                                    style={[styles.more, skin?.footRow, phone ? styles.morePhone : null]}
                                    accessibilityRole="button"
                                    onPress={() => setRowLimits((limits) => ({
                                        ...limits,
                                        [group]: (limits[group] ?? ROWS_AT_FIRST) + ROWS_PER_PRESS,
                                    }))}
                                >
                                    <Text style={styles.moreText}>
                                        {t('sessionsList.overviewShowMore', { count: Math.min(hiddenCount, ROWS_PER_PRESS) })}
                                    </Text>
                                </Pressable>
                            ) : null}
                        </View>
                    </View>
                );
            })}
        </View>
    );
});
