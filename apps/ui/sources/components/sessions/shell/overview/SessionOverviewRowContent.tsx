import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { resolveAgentIdFromSessionMetadata } from '@piggercode/agents';

import { getAgentCore } from '@/agents/catalog/catalog';
import { AgentTile } from '@/agents/registry/AgentTile';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon } from '@/components/ui/icons/Icon';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { Text } from '@/components/ui/text/Text';
import { formatRunningClock } from '@/components/sessions/workState/runningTurnClock';
import { Typography } from '@/constants/Typography';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { Session } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';
import { useThemeSkin } from '@/theme/skins/ThemeSkinContext';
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
    // Beside both lines of a row that its agent leads.
    end: {
        flexShrink: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 9,
    },
    // From the end inwards: in a sidebar too narrow for both, the time goes under the label.
    endWithReason: {
        flexShrink: 1,
        flexDirection: 'row-reverse',
        flexWrap: 'wrap',
        rowGap: 2,
    },
    // Leaves four characters on the widest label whole in the narrowest sidebar.
    linesBesideReason: {
        minWidth: 70,
    },
    reason: {
        maxWidth: '100%',
    },
    reasonText: {
        fontSize: 12,
        lineHeight: 16,
        ...Typography.default(),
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
 * its second line. A skin may lead the row with the agent instead of the mark; the mark, or a label with what the
 * session waits for, then stands at its end. The row around it (press, menus, selection, actions) is the session
 * list's own `SessionItem`.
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
    /** The one colour of everything on the open session's fill, where the usual colours do not read on it. */
    selectedInk: string | null;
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
    const skin = useThemeSkin().sessionList;
    const { group, phone, presentation, selected, selectedInk, session } = props;
    const rowSkin = skin?.rows[group];
    const sessionId = session.id;
    const indicator = presentation.attentionIndicator;
    const waiting = group === 'needsYou';
    const twoLines = phone || (rowSkin?.twoLines ?? waiting);
    const words = statusWords(presentation, props.status, props.reminderDue);
    const markLeads = !rowSkin || rowSkin.lead === 'mark';
    const tile = rowSkin && typeof rowSkin.lead === 'object' ? rowSkin.lead : null;
    const reason = words ? rowSkin?.reason : null;
    // The words stand on the second line or on the label; where neither is, the mark says them to a screen reader.
    const wordsOnSecondLine = markLeads && !reason;
    const spokenWords = words && !reason && !(wordsOnSecondLine && twoLines) ? words : undefined;
    const ringTurns = indicator === 'working' && Boolean(tile?.ring);
    const quiet = indicator === 'none' || indicator === 'reviewed';
    const markAtEnd = !markLeads && !reason && !ringTurns && !quiet;
    const markColor = selectedInk
        ?? resolveSessionRowAttentionIndicatorColor({ indicator, theme, workingSpinnerTone: skin ? 'info' : 'neutral' });
    const agentId = resolveAgentIdFromSessionMetadata(session.metadata);
    const where = [agentId ? t(getAgentCore(agentId).displayNameKey) : '', props.projectName].filter(Boolean).join(' · ');
    const secondLine = [wordsOnSecondLine ? words : null, where].filter(Boolean).join(' · ');
    const quietText = [styles.quietText, phone ? styles.quietTextPhone : null];
    const quietSelected = [selected ? styles.quietTextSelected : null, selectedInk ? { color: selectedInk } : null];
    const secondText = [quietText, rowSkin?.second, quietSelected];
    const metaText = [quietText, rowSkin?.meta, quietSelected];
    // A running session shows how long its turn has run. Without a turn there is no such time, and when it was
    // last used would read as one.
    const time = props.runningSince !== null
        ? <RunningTurnElapsed startedAt={props.runningSince} format={formatRunningClock} style={[metaText, styles.time]} />
        : indicator !== 'working' && props.timeLabel
            ? <Text style={[metaText, styles.time]} numberOfLines={1}>{props.timeLabel}</Text>
            : null;

    const mark = (
        <View
            testID={`session-overview-sign-${sessionId}`}
            accessibilityLabel={spokenWords}
            accessibilityRole={spokenWords ? 'image' : undefined}
            style={[
                styles.signSlot,
                markLeads && twoLines ? (phone ? styles.signSlotTwoLinesPhone : styles.signSlotTwoLines) : null,
                rowSkin?.mark?.slot,
            ]}
        >
            {indicator === 'working' ? (
                <ActivitySpinner
                    testID={`session-overview-sign-spinner-${sessionId}`}
                    size={SPINNER_SIZE}
                    placeMark={rowSkin?.mark?.running}
                    color={markColor}
                    animationEnabled={props.animationEnabled}
                />
            ) : indicator === 'ready' ? (
                <View testID={`session-overview-sign-check-${sessionId}`}>
                    <Icon name="check" size={SIGN_SLOT} color={markColor} />
                </View>
            ) : quiet ? (
                props.identityDisplay === 'none' ? (
                    <StatusDot testID={`session-overview-sign-idle-${sessionId}`} color={selectedInk ?? theme.colors.text.tertiary} size={5} style={styles.idleDot} />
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
    );
    const timeSlot = time ? <View testID={`session-overview-time-${sessionId}`}>{time}</View> : null;
    const meta = (
        <>
            {!twoLines && props.projectName ? (
                <Text testID={`session-overview-project-${sessionId}`} style={[metaText, styles.project]} numberOfLines={1}>
                    {props.projectName}
                </Text>
            ) : null}
            {markAtEnd ? mark : null}
            {timeSlot}
        </>
    );

    return (
        <View style={[styles.row, phone ? styles.rowPhone : null]}>
            {markLeads ? mark : null}
            {tile ? (
                <AgentTile
                    testID={`session-overview-tile-${sessionId}`}
                    ringTestID={`session-overview-sign-ring-${sessionId}`}
                    agentId={agentId}
                    tile={tile}
                    running={ringTurns}
                    animationEnabled={props.animationEnabled}
                    accessibilityLabel={markAtEnd ? undefined : spokenWords}
                />
            ) : null}
            <View style={[styles.lines, reason ? styles.linesBesideReason : null]}>
                <View testID={`session-overview-line-${sessionId}`} style={styles.line}>
                    <View style={styles.titleGroup}>
                        {props.titlePlaceholder ?? (
                            <Text
                                style={[
                                    styles.title,
                                    rowSkin?.title,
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
                    {markLeads ? <>{props.note}{props.actions ?? meta}</> : null}
                </View>
                {twoLines && secondLine ? (
                    <Text testID={`session-overview-second-line-${sessionId}`} style={secondText} numberOfLines={1}>
                        {wordsOnSecondLine && words ? <Text style={[secondText, waiting ? { color: markColor } : null]}>{words}</Text> : null}
                        {wordsOnSecondLine && words && where ? ' · ' : ''}
                        {where}
                    </Text>
                ) : null}
            </View>
            {markLeads ? null : reason && !props.actions ? (
                <View style={[styles.end, styles.endWithReason]}>
                    <View testID={`session-overview-reason-${sessionId}`} style={[styles.reason, reason.box]}>
                        <Text style={[styles.reasonText, reason.text]} numberOfLines={1}>{words}</Text>
                    </View>
                    {timeSlot}
                    {props.note}
                </View>
            ) : (
                <View style={styles.end}>{props.note}{props.actions ?? meta}</View>
            )}
        </View>
    );
});
