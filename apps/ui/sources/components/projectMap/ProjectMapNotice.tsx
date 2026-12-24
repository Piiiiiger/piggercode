import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { SessionWarningActionBanner } from '@/components/sessions/shell/SessionWarningActionBanner';
import { t } from '@/text';

import { useProjectMap, useProjectMapController } from './projectMapContext';

const stylesheet = StyleSheet.create((theme) => ({
    notice: {
        paddingVertical: 8,
        paddingHorizontal: 16,
        backgroundColor: theme.colors.background.canvas,
    },
}));

type Choice = Readonly<{ id: string; label: string; onPress: () => void | Promise<void> }>;

type Notice = Readonly<{
    id: string;
    tone: 'warning' | 'neutral';
    title: string;
    body?: string;
    main?: Choice;
    other?: Choice;
}>;

/** The one thing about the map's file the user should know now; what stops a save comes first. */
function useNotice(props: ProjectMapNoticeProps): Notice | null {
    const controller = useProjectMapController();
    const save = useProjectMap((state) => state.save);
    // What a save that stopped halfway leaves, and also somebody who took the end away: which it was cannot be known.
    const hasOnlyTheBeginning = useProjectMap((state) => (
        state.save.kind === 'conflict' && !!state.save.theirs && state.save.theirs.text !== state.text && state.text.startsWith(state.save.theirs.text)
    ));
    const hasEarlier = useProjectMap((state) => state.earlier !== null);
    const rereadFailure = useProjectMap((state) => state.rereadFailure);
    const editable = useProjectMap((state) => state.editable);

    const saveAgain: Choice = {
        id: 'retry', label: t('projectMap.notice.retry'), onPress: async () => { await controller.settleAndSave(); },
    };
    const openText: Choice = { id: 'open-text', label: t('projectMap.notice.openText'), onPress: props.onOpenText };
    const useTheirs: Choice = { id: 'use-theirs', label: t('projectMap.notice.useTheirs'), onPress: controller.takeTheirs };
    const useMine: Choice = { id: 'use-mine', label: t('projectMap.notice.useMine'), onPress: controller.keepMine };
    if (hasOnlyTheBeginning) {
        return {
            id: 'cut-short',
            tone: 'warning',
            title: t('projectMap.notice.cutShortTitle'),
            body: t('projectMap.notice.cutShortBody'),
            main: useMine,
            other: useTheirs,
        };
    }
    if (save.kind === 'conflict' && save.theirs) {
        return {
            id: 'conflict',
            tone: 'warning',
            title: t('projectMap.notice.conflictTitle'),
            body: t('projectMap.notice.conflictBody'),
            main: useTheirs,
            other: useMine,
        };
    }
    if (save.kind === 'conflict') {
        return {
            id: 'deleted',
            tone: 'warning',
            title: t('projectMap.notice.deletedTitle'),
            body: t('projectMap.notice.deletedBody'),
            main: { id: 'write-again', label: t('projectMap.notice.writeAgain'), onPress: controller.keepMine },
            other: { id: 'leave-deleted', label: t('projectMap.notice.leaveDeleted'), onPress: controller.takeTheirs },
        };
    }
    if (save.kind === 'failed') {
        return { id: 'failed', tone: 'warning', title: t('projectMap.notice.failedTitle'), body: save.message, main: saveAgain };
    }
    if (save.kind === 'folderGone') {
        return {
            id: 'folder-gone',
            tone: 'warning',
            title: t('projectMap.notice.folderGoneTitle'),
            body: t('projectMap.notice.folderGoneBody'),
            main: openText,
            other: saveAgain,
        };
    }
    if (rereadFailure !== null) {
        return {
            id: 'reread',
            tone: 'warning',
            title: t('projectMap.notice.rereadTitle'),
            body: rereadFailure,
            main: { id: 'read-again', label: t('projectMap.notice.retry'), onPress: controller.reread },
        };
    }
    if (hasEarlier) {
        return {
            id: 'earlier',
            tone: 'neutral',
            title: t('projectMap.notice.earlierTitle'),
            body: t('projectMap.notice.earlierBody'),
            main: { id: 'see-earlier', label: t('projectMap.notice.seeEarlier'), onPress: props.onSeeEarlier },
            other: { id: 'put-away', label: t('projectMap.notice.putAway'), onPress: controller.putEarlierAway },
        };
    }
    if (!editable) {
        return {
            id: 'read-only', tone: 'neutral', title: t('projectMap.notice.readOnlyTitle'), body: t('projectMap.notice.readOnlyBody'), main: openText,
        };
    }
    return null;
}

export type ProjectMapNoticeProps = Readonly<{ onOpenText: () => void; onSeeEarlier: () => void }>;

export function ProjectMapNotice(props: ProjectMapNoticeProps) {
    const styles = stylesheet;
    const notice = useNotice(props);
    if (!notice) return null;
    const { main, other } = notice;
    return (
        <View accessibilityLiveRegion="polite" style={styles.notice}>
            <SessionWarningActionBanner
                key={notice.id}
                testID={`project-map-notice:${notice.id}`}
                tone={notice.tone}
                title={notice.title}
                body={notice.body}
                {...(main ? { actionLabel: main.label, actionTestID: `project-map-notice-${main.id}`, onActionPress: main.onPress } : null)}
                secondaryActions={other ? [{
                    key: other.id,
                    label: other.label,
                    accessibilityLabel: other.label,
                    testID: `project-map-notice-${other.id}`,
                    onPress: other.onPress,
                }] : undefined}
            />
        </View>
    );
}
