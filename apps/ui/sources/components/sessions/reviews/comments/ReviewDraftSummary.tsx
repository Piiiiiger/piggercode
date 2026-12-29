import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { useShowSessionTerminal } from '@/components/sessions/nativeTerminal/sessionTerminalActions';
import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { Text } from '@/components/ui/text/Text';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { Modal } from '@/modal';
import { buildReviewCommentsText } from '@/sync/domains/input/reviewComments/reviewCommentPrompt';
import type { ReviewCommentDraft } from '@/sync/domains/input/reviewComments/reviewCommentTypes';
import { useWorkspaceScopeForSession } from '@/sync/domains/session/resolveWorkspaceScopeForSession';
import { useWorkspaceReviewCommentsDrafts } from '@/sync/domains/state/storage';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { setClipboardStringSafe } from '@/utils/ui/clipboard';

import { useWorkspaceReviewCommentDraftHandlers } from './useWorkspaceReviewCommentDraftHandlers';

const TOUCH_TARGET = { minHeight: 48 } as const;

/**
 * The comments written on a session's code. Its agent runs in a terminal, which takes no message from here: the comments
 * are copied as one text and the user pastes it, once the agent is not asking anything a paste would answer.
 */
export function ReviewDraftSummary(props: Readonly<{ sessionId: string }>) {
    const scope = useWorkspaceScopeForSession(props.sessionId);
    const comments = useWorkspaceReviewCommentsDrafts(scope);
    const enabled = useFeatureEnabled('files.reviewComments') === true;
    if (!enabled || !scope || comments.length === 0) return null;
    return <ReviewDraftBar sessionId={props.sessionId} scope={scope} comments={comments} />;
}

function ReviewDraftBar({ sessionId, scope, comments }: Readonly<{
    sessionId: string;
    scope: WorkspaceScopeBase;
    comments: readonly ReviewCommentDraft[];
}>) {
    const { theme } = useUnistyles();
    const { onClearReviewCommentDrafts } = useWorkspaceReviewCommentDraftHandlers(scope);
    const showTerminal = useShowSessionTerminal(sessionId);
    const count = comments.length;

    const copyAndShowTerminal = async () => {
        if (await setClipboardStringSafe(buildReviewCommentsText(comments))) showTerminal();
        else Modal.alert(t('files.reviewComments.copyFailedTitle'), t('files.reviewComments.copyFailedBody'));
    };
    const clear = async () => {
        const confirmed = await Modal.confirm(
            t('files.reviewComments.clearConfirmTitle'),
            t('files.reviewComments.clearConfirmBody', { count }),
            { confirmText: t('files.reviewComments.clear'), destructive: true },
        );
        if (confirmed) onClearReviewCommentDrafts();
    };
    return (
        <View testID="review-drafts-summary" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 8 }}>
            <Text style={{ flexGrow: 1, flexShrink: 1, color: theme.colors.text.secondary }}>
                {t('files.reviewComments.summary', { count })}
            </Text>
            <ToolbarButton
                testID="review-drafts-clear"
                label={t('files.reviewComments.clear')}
                onPress={() => fireAndForget(clear(), { tag: 'ReviewDraftSummary.clear' })}
                style={TOUCH_TARGET}
            />
            <ToolbarButton
                testID="review-drafts-copy"
                label={t('files.reviewComments.copyAndShowTerminal')}
                onPress={() => fireAndForget(copyAndShowTerminal(), { tag: 'ReviewDraftSummary.copy' })}
                style={TOUCH_TARGET}
            />
        </View>
    );
}
