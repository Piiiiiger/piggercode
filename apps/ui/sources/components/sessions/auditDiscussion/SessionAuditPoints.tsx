import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { AuditAgentId, AuditDiscussionLedgerV1, AuditDiscussionPointV1 } from '@piggercode/protocol';

import { resolveBuiltInAgentTitle } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { ExpandableItem, type ExpandableItemHeaderState } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ITEM_ICON_BOX_SIZE, ITEM_ICON_MARGIN_RIGHT, ITEM_ROW_PADDING_HORIZONTAL } from '@/components/ui/lists/itemDensityMetrics';
import { useResolvedItemDensity } from '@/components/ui/lists/useResolvedItemDensity';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import {
    groupAuditPoints,
    listAuditExchange,
    readAuditTitle,
    type AuditExchangeEntry,
    type AuditPointOutcome,
} from './sessionAuditPresentation';

const OUTCOME_ICON: Record<AuditPointOutcome, Readonly<{ name: IconName; tone: 'success' | 'warning' | 'info' | 'neutral' }>> = {
    question: { name: 'question', tone: 'warning' },
    notAgreed: { name: 'warning-circle', tone: 'warning' },
    awaitingReply: { name: 'clock', tone: 'info' },
    checking: { name: 'clock', tone: 'info' },
    unfinished: { name: 'minus-circle', tone: 'neutral' },
    adopted: { name: 'check-circle', tone: 'success' },
    noChange: { name: 'check-circle', tone: 'neutral' },
    decided: { name: 'check-circle', tone: 'success' },
};

function AuditExchangeLine(props: Readonly<{ entry: AuditExchangeEntry; showRound: boolean; iconColumn: number; iconGap: number }>) {
    const { theme } = useUnistyles();
    const { entry } = props;
    const speaker = entry.agentId ? resolveBuiltInAgentTitle(entry.agentId) ?? entry.agentId : t('auditDiscussion.points.you');
    const text = entry.text
        ?? (entry.decision && entry.decision !== 'custom_directive' ? t(`auditDiscussion.points.decision.${entry.decision}`) : null);
    return (
        <View style={styles.entry}>
            <View style={[styles.entryIcon, { width: props.iconColumn, marginRight: props.iconGap }]}>
                {entry.agentId
                    ? <AgentIcon agentId={entry.agentId} size={ICON_SIZE.sm} />
                    : <Icon name="user-circle" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />}
            </View>
            <View style={styles.entryBody}>
                <View style={styles.entryLine}>
                    <Text style={styles.entrySpeaker}>{speaker}</Text>
                    <Text style={styles.entryFact}>{t(`auditDiscussion.points.act.${entry.act}`)}</Text>
                    {props.showRound ? (
                        <Text style={[styles.entryFact, styles.entryRound]}>{t('auditDiscussion.review.round', { round: entry.round })}</Text>
                    ) : null}
                </View>
                {text ? <MarkdownView markdown={text} textStyle={styles.entryText} selectable /> : null}
                {entry.options?.map((option, index) => (
                    <Text key={option} selectable style={styles.entryText}>{`${index + 1}. ${option}`}</Text>
                ))}
            </View>
        </View>
    );
}

/** Mounted by the row while it is open or closing, so a closed row lists nothing. */
function AuditExchange(props: Readonly<{ point: AuditDiscussionPointV1; primaryAgentId: AuditAgentId; showRound: boolean; hasIcon: boolean }>) {
    const density = useResolvedItemDensity();
    const entries = React.useMemo(() => listAuditExchange(props.point, props.primaryAgentId), [props.point, props.primaryAgentId]);
    return (
        <View style={[styles.exchange, { paddingHorizontal: ITEM_ROW_PADDING_HORIZONTAL[density] }]}>
            {entries.map((entry) => (
                <AuditExchangeLine
                    key={entry.key}
                    entry={entry}
                    showRound={props.showRound}
                    iconColumn={props.hasIcon ? ITEM_ICON_BOX_SIZE[density] : ICON_SIZE.sm}
                    iconGap={props.hasIcon ? ITEM_ICON_MARGIN_RIGHT[density] : 10}
                />
            ))}
        </View>
    );
}

const AuditPointRow = React.memo(function AuditPointRow(props: Readonly<{
    point: AuditDiscussionPointV1;
    outcome: AuditPointOutcome | null;
    primaryAgentId: AuditAgentId;
    showRound: boolean;
    showDivider?: boolean;
}>) {
    const { point, outcome } = props;
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const icon = outcome ? OUTCOME_ICON[outcome] : null;
    const header = ({ expanded, headerProps }: ExpandableItemHeaderState) => (
        <Item
            {...headerProps}
            testID={`audit-point-row:${point.pointId}`}
            title={readAuditTitle(point.title)}
            titleLines={0}
            subtitle={outcome && point.severity !== 'minor'
                ? `${t(`auditDiscussion.points.severity.${point.severity}`)} · ${t(`auditDiscussion.points.outcome.${outcome}`)}`
                : undefined}
            icon={icon ? (
                <Icon
                    name={icon.name}
                    size={ICON_SIZE.md}
                    color={icon.tone === 'neutral' ? theme.colors.text.secondary : theme.colors.state[icon.tone].foreground}
                />
            ) : undefined}
            rightElement={(
                <View style={styles.trailing}>
                    <Text style={styles.pointId}>{point.pointId}</Text>
                    <Icon name={expanded ? 'caret-up' : 'caret-down'} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                </View>
            )}
            showChevron={false}
        />
    );
    return (
        <ExpandableItem expanded={open} onExpandedChange={setOpen} header={header} showDivider={props.showDivider}>
            <AuditExchange point={point} primaryAgentId={props.primaryAgentId} showRound={props.showRound} hasIcon={icon !== null} />
        </ExpandableItem>
    );
});

/** What the reviewers raised: issues with their outcome, then suggestions nobody has to answer. Each opens to its exchange. */
export const SessionAuditPoints = React.memo(function SessionAuditPoints(props: Readonly<{
    ledger: AuditDiscussionLedgerV1;
    sessionRunning: boolean;
}>) {
    const { ledger, sessionRunning } = props;
    const { issues, suggestions } = React.useMemo(() => groupAuditPoints(ledger, sessionRunning), [ledger, sessionRunning]);
    const row = { primaryAgentId: ledger.primaryAgentId, showRound: ledger.round > 1 };
    return (
        <>
            {issues.length > 0 ? (
                <ItemGroup title={t('auditDiscussion.points.issues', { count: issues.length })}>
                    {issues.map(({ point, outcome }) => <AuditPointRow key={point.pointId} point={point} outcome={outcome} {...row} />)}
                </ItemGroup>
            ) : null}
            {suggestions.length > 0 ? (
                <ItemGroup title={t('auditDiscussion.points.suggestions', { count: suggestions.length })}>
                    {suggestions.map((point) => <AuditPointRow key={point.pointId} point={point} outcome={null} {...row} />)}
                </ItemGroup>
            ) : null}
        </>
    );
});

const styles = StyleSheet.create((theme) => ({
    trailing: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    pointId: {
        ...Typography.tabular(),
        fontSize: 13,
        color: theme.colors.text.secondary,
    },
    exchange: {
        paddingTop: 8,
        paddingBottom: 18,
        gap: 16,
    },
    entry: {
        flexDirection: 'row',
    },
    entryIcon: {
        height: 20,
        alignItems: 'center',
        justifyContent: 'center',
    },
    entryBody: {
        flex: 1,
        minWidth: 0,
        gap: 4,
    },
    entryLine: {
        flexDirection: 'row',
        alignItems: 'baseline',
        gap: 8,
    },
    entrySpeaker: {
        ...Typography.default('semiBold'),
        fontSize: 13,
        lineHeight: 20,
        color: theme.colors.text.primary,
    },
    entryFact: {
        ...Typography.default(),
        fontSize: 13,
        lineHeight: 20,
        color: theme.colors.text.secondary,
    },
    entryRound: {
        marginLeft: 'auto',
    },
    entryText: {
        ...Typography.default(),
        fontSize: 14,
        lineHeight: 21,
        color: theme.colors.text.primary,
    },
}));
