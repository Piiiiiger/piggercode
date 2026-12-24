import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { resolveAgentIdFromSessionMetadata } from '@piggercode/agents';

import { getAgentCore } from '@/agents/catalog/catalog';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon } from '@/components/ui/icons/Icon';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { Text } from '@/components/ui/text/Text';
import { formatRunningClock } from '@/components/sessions/workState/runningTurnClock';
import { Typography } from '@/constants/Typography';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { Session } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';
import type { SessionStatus } from '@/utils/sessions/sessionUtils';

import { RunningTurnElapsed } from '../row/RunningTurnElapsed';
import type { SessionRowPresentation } from '../row/resolveSessionRowPresentation';
import { resolveSessionRowAttentionIndicatorColor } from '../row/sessionRowAttentionColors';
import { SessionListIdentity, type SessionListIdentityDisplay } from '../SessionListIdentity';
import type { SessionOverviewGroup } from './sessionOverviewGroupIds';

const SIGN_SLOT = 14;
const SPINNER_SIZE = 12;

const stylesheet = StyleSheet.create((theme) => ({
    row: {
        flex: 1,
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 9,
    },
    rowPhone: {
        gap: 10,
    },
    // The mark belongs to the title, so it sits on the first line when there are two.
    signSlot: {
        width: SIGN_SLOT,
        height: SIGN_SLOT,
        alignItems: 'center',
        justifyContent: 'center',
    },
    signSlotTwoLines: {
        alignSelf: 'flex-start',
        marginTop: 2,
    },
    signSlotTwoLinesPhone: {
        alignSelf: 'flex-start',
        marginTop: 3,
    },
    idleDot: {
        opacity: 0.55,
    },
    lines: {
        flex: 1,
        minWidth: 0,
    },
    line: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 9,
    },
    titleGroup: {
        flex: 1,
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
    },
    title: {
        flexShrink: 1,
        minWidth: 0,
        fontSize: 13,
        lineHeight: 18,
        ...Typography.default(),
    },
    titlePhone: {
        fontSize: 15,
        lineHeight: 20,
    },
    titleStrong: {
        ...Typography.default('semiBold'),
    },
    quietText: {
        fontSize: 12,
        lineHeight: 16,
        color: theme.colors.text.tertiary,
        ...Typography.default(),
    },
    quietTextPhone: {
        fontSize: 13,
        lineHeight: 17,
    },
    quietTextSelected: {
        color: theme.colors.text.secondary,
    },
    project: {
        maxWidth: 84,
        flexShrink: 0,
    },
    time: {
        flexShrink: 0,
        ...Typography.tabular(),
    },
}));

/** What the session is doing or waits for, in words; null when there is nothing to say. */
function statusWords(presentation: SessionRowPresentation, status: SessionStatus, reminderDue: boolean): string | null {
    switch (presentation.attentionIndicator) {
        case 'permission':
            return t('status.permissionRequired');
        case 'action':
            // Also a message that could not be delivered, while the session's own status is only "online".
            return t('status.actionRequired');
        case 'unread':
            return t('status.unread');
        case 'working':
            return status.state === 'thinking' ? t('status.running') : status.statusText;
        case 'standing':
            return reminderDue ? t('sessionsList.reminders.due') : t('status.keptInAttention');
        default:
            return presentation.statusTextKey ? t(presentation.statusTextKey) : null;
    }
}

/**
 * A session's row in the groups above the explorer: its mark, title, project and time on one line, and under it,
 * for a session that waits for the user, what it waits for and by which agent and where. On a phone every row has
 * its second line. The row around it (press, menus, selection, actions) is the session list's own `SessionItem`.
 */
export const SessionOverviewRowContent = React.memo(function SessionOverviewRowContent(props: Readonly<{
    group: SessionOverviewGroup;
    session: Session | SessionListRenderableSession;
    phone: boolean;
    title: string;
    titleColor: string;
    /** Stands in for the title while the session's name is still being read. */
    titlePlaceholder?: React.ReactNode;
    /** The row's own marks beside its title (its server, a draft, a reminder). */
    titleMarks?: React.ReactNode;
    selected: boolean;
    presentation: SessionRowPresentation;
    status: SessionStatus;
    reminderDue: boolean;
    projectName: string;
    timeLabel: string;
    runningSince: number | null;
    identityDisplay: SessionListIdentityDisplay;
    identityMonochrome: boolean;
    animationEnabled: boolean;
    /** The row's actions, which stand where its project and time are while the pointer is on it. */
    actions?: React.ReactNode;
    /** A word on what the user just did to the row, before its actions or time. */
    note?: React.ReactNode;
}>) {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const { group, phone, presentation, selected, session } = props;
    const sessionId = session.id;
    const indicator = presentation.attentionIndicator;
    const waiting = group === 'needsYou';
    const twoLines = phone || waiting;
    const words = statusWords(presentation, props.status, props.reminderDue);
    const markColor = resolveSessionRowAttentionIndicatorColor({ indicator, theme, workingSpinnerTone: 'neutral' });
    const agentId = resolveAgentIdFromSessionMetadata(session.metadata);
    const where = [agentId ? t(getAgentCore(agentId).displayNameKey) : '', props.projectName].filter(Boolean).join(' · ');
    const quietText = [styles.quietText, phone ? styles.quietTextPhone : null, selected ? styles.quietTextSelected : null];
    // A running session shows how long its turn has run. Without a turn there is no such time, and when it was
    // last used would read as one.
    const time = props.runningSince !== null
        ? <RunningTurnElapsed startedAt={props.runningSince} format={formatRunningClock} style={[quietText, styles.time]} />
        : indicator !== 'working' && props.timeLabel
            ? <Text style={[quietText, styles.time]} numberOfLines={1}>{props.timeLabel}</Text>
            : null;

    return (
        <View style={[styles.row, phone ? styles.rowPhone : null]}>
            <View
                testID={`session-overview-sign-${sessionId}`}
                // The second line says it in words; without one, the mark does.
                accessibilityLabel={!twoLines && words ? words : undefined}
                accessibilityRole={!twoLines && words ? 'image' : undefined}
                style={[
                    styles.signSlot,
                    twoLines ? (phone ? styles.signSlotTwoLinesPhone : styles.signSlotTwoLines) : null,
                ]}
            >
                {indicator === 'working' ? (
                    <ActivitySpinner
                        testID={`session-overview-sign-spinner-${sessionId}`}
                        size={SPINNER_SIZE}
                        color={markColor}
                        animationEnabled={props.animationEnabled}
                    />
                ) : indicator === 'ready' ? (
                    <View testID={`session-overview-sign-check-${sessionId}`}>
                        <Icon name="check" size={SIGN_SLOT} color={markColor} />
                    </View>
                ) : indicator === 'none' || indicator === 'reviewed' ? (
                    props.identityDisplay === 'none' ? (
                        <StatusDot testID={`session-overview-sign-idle-${sessionId}`} color={theme.colors.text.tertiary} size={5} style={styles.idleDot} />
                    ) : (
                        <SessionListIdentity
                            testID={`session-overview-sign-agent-${sessionId}`}
                            session={session}
                            display={props.identityDisplay}
                            avatarSize={SIGN_SLOT}
                            agentLogoSize={SIGN_SLOT}
                            monochrome={props.identityMonochrome}
                            color={props.titleColor}
                        />
                    )
                ) : (
                    <StatusDot testID={`session-overview-sign-dot-${sessionId}`} color={markColor} size={waiting ? 8 : 6} />
                )}
            </View>
            <View style={styles.lines}>
                <View testID={`session-overview-line-${sessionId}`} style={styles.line}>
                    <View style={styles.titleGroup}>
                        {props.titlePlaceholder ?? (
                            <Text
                                style={[
                                    styles.title,
                                    phone ? styles.titlePhone : null,
                                    waiting || selected ? styles.titleStrong : null,
                                    { color: props.titleColor },
                                ]}
                                numberOfLines={1}
                            >
                                {props.title}
                            </Text>
                        )}
                        {props.titleMarks}
                    </View>
                    {props.note}
                    {props.actions ?? (
                        <>
                            {!twoLines && props.projectName ? (
                                <Text testID={`session-overview-project-${sessionId}`} style={[quietText, styles.project]} numberOfLines={1}>
                                    {props.projectName}
                                </Text>
                            ) : null}
                            {time ? <View testID={`session-overview-time-${sessionId}`}>{time}</View> : null}
                        </>
                    )}
                </View>
                {twoLines && (words || where) ? (
                    <Text testID={`session-overview-second-line-${sessionId}`} style={quietText} numberOfLines={1}>
                        {words ? <Text style={[quietText, waiting ? { color: markColor } : null]}>{words}</Text> : null}
                        {words && where ? ' · ' : ''}
                        {where}
                    </Text>
                ) : null}
            </View>
        </View>
    );
});
