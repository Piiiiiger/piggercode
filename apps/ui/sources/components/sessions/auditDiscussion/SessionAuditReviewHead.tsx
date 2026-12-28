import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
    collectAuditSlotConclusions,
    type AuditBadgeCode,
    type AuditDiscussionLedgerV1,
    type AuditSlotConclusionV1,
} from '@piggercode/protocol';

import { resolveBuiltInAgentTitle } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { Icon } from '@/components/ui/icons/Icon';
import { useLayoutMaxWidth } from '@/components/ui/layout/layout';
import { resolveItemGroupHeaderHorizontalInsetPx } from '@/components/ui/lists/itemGroupSpacing';
import { formatRelativeTimeShort } from '@/components/ui/selectionList/formatRelativeTimeShort';
import { StatusPill, type StatusPillVariant } from '@/components/ui/status/StatusPill';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useNowMs } from '@/hooks/time/useNowMs';
import { t } from '@/text';

import { readAuditTitle, type AuditReviewStanding, type AuditReviewState } from './sessionAuditPresentation';

const LEAD_WIDTH = 18;
const LEAD_GAP = 10;

const STANDING_VARIANT: Record<AuditReviewStanding, StatusPillVariant> = {
    reviewing: 'info',
    responding: 'info',
    awaitingUser: 'warning',
    forUser: 'warning',
    agreed: 'success',
    ended: 'neutral',
    unavailable: 'neutral',
    interrupted: 'neutral',
    unfinished: 'neutral',
    cancelled: 'neutral',
};

function standingLabel({ standing, round, maxRounds }: AuditReviewState): string {
    switch (standing) {
        case 'reviewing':
            return t('auditDiscussion.standing.reviewing', { round, maxRounds });
        case 'responding':
            return t('auditDiscussion.standing.responding', { round, maxRounds });
        case 'awaitingUser':
            return t('auditDiscussion.standing.awaitingUser');
        case 'forUser':
            return t('auditDiscussion.standing.forUser');
        case 'agreed':
            return t('auditDiscussion.standing.agreed');
        case 'ended':
            return t('auditDiscussion.standing.ended');
        case 'cancelled':
            return t('auditDiscussion.standing.cancelled');
        case 'unavailable':
        case 'interrupted':
        case 'unfinished':
            return t('auditDiscussion.standing.unfinished');
    }
}

function standingDetail({ standing, disputedCount, questionCount }: AuditReviewState): string | null {
    switch (standing) {
        case 'awaitingUser':
            return t('auditDiscussion.standingDetail.awaitingUser');
        case 'forUser':
            if (questionCount === 0) return t('auditDiscussion.standingDetail.disputed', { count: disputedCount });
            if (disputedCount === 0) return t('auditDiscussion.standingDetail.questions', { count: questionCount });
            return t('auditDiscussion.standingDetail.disputedAndQuestions', { disputed: disputedCount, questions: questionCount });
        case 'unavailable':
            return t('auditDiscussion.standingDetail.unavailable');
        case 'interrupted':
            return t('auditDiscussion.standingDetail.interrupted');
        default:
            return null;
    }
}

function translateAuditBadge(code: AuditBadgeCode): string {
    switch (code) {
        case 'same_provider_adversarial':
            return t('auditDiscussion.badges.sameProviderAdversarial');
        case 'preset_fallback_to_auto':
            return t('auditDiscussion.badges.presetFallbackToAuto');
        case 'cross_provider_fallback':
            return t('auditDiscussion.badges.crossProviderFallback');
        case 'quota_unknown':
            return t('auditDiscussion.badges.quotaUnknown');
    }
}

/** The page's opening text: no box of its own, on the left edge the groups' headings below have. */
export function SessionAuditHeadFrame(props: Readonly<{ children: React.ReactNode }>) {
    const maxWidth = useLayoutMaxWidth();
    return <View style={[styles.frame, { maxWidth }]}>{props.children}</View>;
}

/** What a review is at: one word with the facts beside it and, where that leaves something open, one sentence. */
export function SessionAuditStanding(props: Readonly<{
    state: AuditReviewState;
    facts?: React.ReactNode;
    note?: string | null;
}>) {
    const { state } = props;
    const detail = props.note ?? standingDetail(state);
    return (
        <View style={styles.standing}>
            <View style={styles.standingLine}>
                <StatusPill
                    testID="audit-review-standing"
                    variant={STANDING_VARIANT[state.standing]}
                    label={standingLabel(state)}
                    labelVariant="phrase"
                    isPulsing={state.standing === 'reviewing' || state.standing === 'responding'}
                />
                {props.facts}
            </View>
            {detail ? <Text style={styles.detail}>{detail}</Text> : null}
        </View>
    );
}

/** Its own component, so that the clock redraws this line only. */
const AuditReviewFacts = React.memo(function AuditReviewFacts(props: Readonly<{ ledger: AuditDiscussionLedgerV1; kind: string }>) {
    const { brief, tier, status, round, updatedAtMs } = props.ledger;
    const nowMs = useNowMs();
    const goesOn = status === 'running' || status === 'awaiting_primary';
    const facts = [
        brief.title ? props.kind : null,
        t(tier === 'high' ? 'auditDiscussion.review.highTier' : 'auditDiscussion.review.standardTier'),
        goesOn ? null : t('auditDiscussion.review.rounds', { count: round }),
        formatRelativeTimeShort(updatedAtMs, nowMs),
    ].filter((fact) => fact !== null);
    return <Text style={styles.facts}>{facts.join(' · ')}</Text>;
});

function AuditReviewer(props: Readonly<{ slot: AuditSlotConclusionV1; lastRound: number }>) {
    const { participant, round } = props.slot;
    const { effectiveAgentId, effectiveModelId, effectiveReasoningEffort, badges, conclusion, slotId } = participant;
    const model = [effectiveModelId, effectiveReasoningEffort].filter(Boolean).join(' · ');
    return (
        <View testID={`audit-reviewer:${slotId}`} style={styles.reviewer}>
            <View style={styles.lead}>
                <AgentIcon agentId={effectiveAgentId} size={LEAD_WIDTH} />
            </View>
            <View style={styles.reviewerBody}>
                <View style={styles.reviewerLine}>
                    <Text style={styles.reviewerName}>{resolveBuiltInAgentTitle(effectiveAgentId) ?? effectiveAgentId}</Text>
                    {model ? <Text style={styles.reviewerFact}>{model}</Text> : null}
                    {badges.map((badge) => (
                        <Text key={badge} testID={`audit-badge:${badge}`} style={styles.reviewerFact}>{translateAuditBadge(badge)}</Text>
                    ))}
                    {round !== null && round < props.lastRound ? (
                        <Text style={styles.reviewerFact}>{t('auditDiscussion.review.round', { round })}</Text>
                    ) : null}
                </View>
                {conclusion ? <MarkdownView markdown={conclusion} textStyle={styles.conclusion} selectable /> : null}
            </View>
        </View>
    );
}

/** The text the main model wrote for the reviewers: long and theirs, so it waits closed. */
function AuditBrief(props: Readonly<{ goal: string }>) {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    return (
        <View style={styles.brief}>
            <Pressable
                testID="audit-brief-toggle"
                accessibilityRole="button"
                accessibilityState={{ expanded: open }}
                aria-expanded={open}
                hitSlop={8}
                onPress={() => setOpen((value) => !value)}
                style={({ pressed }) => [styles.briefToggle, pressed ? styles.briefTogglePressed : null]}
            >
                <View style={styles.lead}>
                    <Icon name={open ? 'caret-down' : 'caret-right'} size={14} color={theme.colors.text.secondary} />
                </View>
                <Text style={styles.briefLabel}>{t('auditDiscussion.review.brief')}</Text>
            </Pressable>
            {open ? (
                <View style={styles.briefBody}>
                    <MarkdownView markdown={props.goal} textStyle={styles.briefText} selectable />
                </View>
            ) : null}
        </View>
    );
}

export const SessionAuditReviewHead = React.memo(function SessionAuditReviewHead(props: Readonly<{
    ledger: AuditDiscussionLedgerV1;
    state: AuditReviewState;
    cancelling: boolean;
    /** Absent where there is nothing to cancel. */
    onCancel?: () => void;
}>) {
    const { ledger, state } = props;
    const { brief, points } = ledger;
    const kind = t(brief.kind === 'diff' ? 'auditDiscussion.review.diff' : 'auditDiscussion.review.proposal');
    const slots = React.useMemo(() => collectAuditSlotConclusions(ledger), [ledger]);
    const raisedNothing = state.standing === 'agreed'
        && points.length === 0
        && !slots.some(({ participant }) => participant.conclusion);
    return (
        <SessionAuditHeadFrame>
            <View style={styles.topic}>
                <View style={styles.titleLine}>
                    <Text testID="audit-review-title" accessibilityRole="header" selectable style={styles.title}>
                        {brief.title ? readAuditTitle(brief.title) : kind}
                    </Text>
                    {props.onCancel ? (
                        <ToolbarButton
                            testID="audit-abort-button"
                            label={t('auditDiscussion.review.cancel')}
                            disabled={props.cancelling}
                            onPress={props.onCancel}
                        />
                    ) : null}
                </View>
                <SessionAuditStanding
                    state={state}
                    facts={<AuditReviewFacts ledger={ledger} kind={kind} />}
                    note={raisedNothing ? t('auditDiscussion.standingDetail.noIssues') : null}
                />
            </View>
            {slots.map((slot) => (
                <AuditReviewer key={slot.participant.slotId} slot={slot} lastRound={ledger.round} />
            ))}
            <AuditBrief goal={brief.goal} />
        </SessionAuditHeadFrame>
    );
});

const styles = StyleSheet.create((theme) => ({
    frame: {
        width: '100%',
        alignSelf: 'center',
        paddingHorizontal: resolveItemGroupHeaderHorizontalInsetPx(),
        paddingTop: 20,
        gap: 16,
    },
    topic: {
        gap: 8,
    },
    titleLine: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        justifyContent: 'space-between',
        gap: 16,
    },
    title: {
        ...Typography.default('semiBold'),
        flex: 1,
        minWidth: 0,
        fontSize: 20,
        lineHeight: 28,
        color: theme.colors.text.primary,
    },
    standing: {
        gap: 10,
    },
    standingLine: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        columnGap: 10,
        rowGap: 6,
    },
    detail: {
        ...Typography.default(),
        fontSize: 14,
        lineHeight: 21,
        color: theme.colors.text.primary,
    },
    facts: {
        ...Typography.default(),
        flexShrink: 1,
        fontSize: 13,
        lineHeight: 18,
        color: theme.colors.text.secondary,
    },
    /** What stands before a line: a logo or the caret. The words after it share one left edge. */
    lead: {
        width: LEAD_WIDTH,
        height: 20,
        marginRight: LEAD_GAP,
        alignItems: 'center',
        justifyContent: 'center',
    },
    reviewer: {
        flexDirection: 'row',
    },
    reviewerBody: {
        flex: 1,
        minWidth: 0,
        gap: 4,
    },
    reviewerLine: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'baseline',
        columnGap: 10,
        rowGap: 2,
    },
    reviewerName: {
        ...Typography.default('semiBold'),
        fontSize: 14,
        lineHeight: 20,
        color: theme.colors.text.primary,
    },
    reviewerFact: {
        ...Typography.default(),
        fontSize: 13,
        lineHeight: 20,
        color: theme.colors.text.secondary,
    },
    conclusion: {
        ...Typography.default(),
        fontSize: 14,
        lineHeight: 21,
        color: theme.colors.text.primary,
    },
    brief: {
        gap: 8,
    },
    briefToggle: {
        flexDirection: 'row',
        alignItems: 'center',
        alignSelf: 'flex-start',
    },
    briefBody: {
        paddingLeft: LEAD_WIDTH + LEAD_GAP,
    },
    briefTogglePressed: {
        opacity: 0.6,
    },
    briefLabel: {
        ...Typography.default(),
        fontSize: 13,
        lineHeight: 20,
        color: theme.colors.text.secondary,
    },
    briefText: {
        ...Typography.default(),
        fontSize: 13,
        lineHeight: 20,
        color: theme.colors.text.secondary,
    },
}));
