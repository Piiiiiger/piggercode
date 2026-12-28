import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useAppPaneScope } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { SessionAuditDiscussionSurface } from '@/components/sessions/auditDiscussion/SessionAuditDiscussionSurface';
import { useSessionAuditSummary } from '@/components/sessions/auditDiscussion/useSessionAuditSummary';
import { SessionScmReviewDetailsView } from '@/components/sessions/files/views/SessionScmReviewDetailsView';
import { DetailsTabSurface } from '@/components/sessions/panes/details/DetailsTabSurface';
import { getSessionReviewSection, selectSessionReviewSection, type SessionReviewSection } from '@/components/sessions/panes/sessionPaneActions';
import { SegmentedTabBar, type SegmentedTab } from '@/components/ui/navigation/SegmentedTabBar';
import { t } from '@/text';

export type SessionReviewDetailsViewProps = Readonly<{
    sessionId: string;
    scopeId: string;
    /** Whether this page is the one in front. */
    isActive: boolean;
}>;

/** The review of a session: the code it changed, and what other models say about its plan. */
export const SessionReviewDetailsView = React.memo(function SessionReviewDetailsView(props: SessionReviewDetailsViewProps) {
    const { sessionId, scopeId } = props;
    const pane = useAppPaneScope(scopeId);
    const { setDetailsTabState } = pane;
    const section = getSessionReviewSection(pane);
    const waitingForUser = useSessionAuditSummary(sessionId)?.pendingUserDecisionCount ?? 0;

    // A part is built when it is first opened, and kept from then on.
    const [opened, setOpened] = React.useState<readonly SessionReviewSection[]>([section]);
    if (!opened.includes(section)) setOpened([...opened, section]);
    // Except on a phone, where the long list of changes is never kept behind another page.
    const keepsChanges = section === 'changes' || Platform.OS === 'web';

    const tabs = React.useMemo((): readonly SegmentedTab<SessionReviewSection>[] => [
        { id: 'changes', label: t('files.toolbar.changedFiles') },
        {
            id: 'models',
            label: t('auditDiscussion.title'),
            badgeCount: waitingForUser,
            accessibilityLabel: waitingForUser > 0 ? t('auditDiscussion.toolbar.awaitingDecision', { count: waitingForUser }) : undefined,
        },
    ], [waitingForUser]);
    const select = React.useCallback(
        (next: SessionReviewSection) => selectSessionReviewSection({ setDetailsTabState }, next),
        [setDetailsTabState],
    );

    return (
        <View style={styles.page}>
            <View style={styles.bar}>
                <View style={styles.tabs}>
                    <SegmentedTabBar tabs={tabs} activeTabId={section} onSelectTab={select} testIDPrefix="session-review-section" />
                </View>
            </View>
            <View style={styles.parts}>
                {opened.includes('changes') && keepsChanges ? (
                    <DetailsTabSurface isActive={section === 'changes'}>
                        <SessionScmReviewDetailsView sessionId={sessionId} scopeId={scopeId} isActive={props.isActive && section === 'changes'} />
                    </DetailsTabSurface>
                ) : null}
                {opened.includes('models') ? (
                    <DetailsTabSurface isActive={section === 'models'}>
                        <SessionAuditDiscussionSurface sessionId={sessionId} isActive={props.isActive && section === 'models'} />
                    </DetailsTabSurface>
                ) : null}
            </View>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    page: {
        flex: 1,
        minHeight: 0,
        minWidth: 0,
    },
    bar: {
        paddingHorizontal: 12,
        paddingVertical: 10,
        borderBottomWidth: Platform.select({ ios: 0.33, default: 1 }),
        borderBottomColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.inset,
    },
    tabs: {
        width: '100%',
        maxWidth: 360,
    },
    parts: {
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        position: 'relative',
    },
}));
