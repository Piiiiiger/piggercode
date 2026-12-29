import { isActionEnabledByActionsSettings } from '@piggercode/protocol';
import * as React from 'react';
import { router } from 'expo-router';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { CodeBlockView } from '@/components/ui/code/blocks/CodeBlockView';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { isOpenApprovalInboxArtifact, readApprovalRequest } from '@/sync/domains/artifacts/approvalArtifacts';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { useArtifact, useSetting } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';
import { t } from '@/text';

import { describeApprovalRequest, type ApprovalRequestContext } from './describeApprovalRequest';

const styles = StyleSheet.create((theme) => ({
    content: {
        paddingHorizontal: 16,
        paddingTop: 4,
        paddingBottom: 20,
        gap: 18,
    },
    note: {
        fontSize: 14,
        lineHeight: 20,
        color: theme.colors.text.secondary,
        ...Typography.default(),
    },
    part: {
        gap: 8,
    },
    label: {
        fontSize: 14,
        color: theme.colors.text.primary,
        ...Typography.default('semiBold'),
    },
}));

function LabelledCode(props: Readonly<{ label: string; code: string; language: string }>) {
    return (
        <View style={styles.part}>
            <Text style={styles.label}>{props.label}</Text>
            <CodeBlockView code={props.code} language={props.language} showCopyButton wrap />
        </View>
    );
}

/** What the action would run with, which the inbox itself does not hold: undefined while it loads, null when it cannot be read. */
function useRequestedArguments(artifactId: string): string | null | undefined {
    const [text, setText] = React.useState<string | null>();
    React.useEffect(() => {
        let active = true;
        void sync.fetchArtifactWithBody(artifactId).then((artifact) => {
            if (!active) return;
            const request = artifact ? readApprovalRequest(artifact) : null;
            setText(request ? JSON.stringify(request.actionArgs ?? {}, null, 2) : null);
        });
        return () => { active = false; };
    }, [artifactId]);
    return text;
}

function ApprovalRequestDialog(props: CustomModalInjectedProps & Readonly<{ artifactId: string }>) {
    const { theme } = useUnistyles();
    const { artifactId, onClose } = props;
    const artifact = useArtifact(artifactId);
    const isOpen = artifact !== null && isOpenApprovalInboxArtifact(artifact);
    const requestedArguments = useRequestedArguments(artifactId);
    const isAnsweredByCommand = isActionEnabledByActionsSettings('approval.request.decide', useSetting('actionsSettingsV1'), { surface: 'cli' });

    React.useEffect(() => {
        if (!isOpen) onClose();
    }, [isOpen, onClose]);

    return (
        <View style={styles.content}>
            {requestedArguments === undefined ? <ActivitySpinner color={theme.colors.text.secondary} /> : null}
            {requestedArguments === null ? (
                <Text testID="approval-request-arguments-unavailable" style={styles.note}>
                    {t('approvals.argumentsUnavailable')}
                </Text>
            ) : null}
            {requestedArguments ? (
                <LabelledCode label={t('approvals.arguments')} code={requestedArguments} language="json" />
            ) : null}

            {isAnsweredByCommand ? (
                <>
                    <Text style={styles.note}>{t('approvals.instruction')}</Text>
                    <LabelledCode label={t('approvals.approve')} code={`piggercode session approve ${artifactId}`} language="bash" />
                    <LabelledCode label={t('approvals.reject')} code={`piggercode session reject ${artifactId}`} language="bash" />
                </>
            ) : (
                <>
                    <Text style={styles.note}>{t('approvals.turnedOff')}</Text>
                    <RoundButton
                        testID="approval-request-open-settings"
                        size="normal"
                        title={t('approvals.openSettings')}
                        onPress={() => {
                            onClose();
                            router.push('/settings/actions/approval.request.decide');
                        }}
                    />
                </>
            )}
        </View>
    );
}

/**
 * Shows an action that waits for approval and the commands that answer it. The app does not answer it itself: an
 * approved action runs where the answer is given, and only the command line can run one.
 */
export function openApprovalRequestDialog(artifact: DecryptedArtifact, context: ApprovalRequestContext | null): void {
    Modal.show({
        component: ApprovalRequestDialog,
        props: { artifactId: artifact.id },
        chrome: {
            kind: 'card',
            title: t('approvals.title'),
            subtitle: describeApprovalRequest(artifact, context).join(' · '),
            testID: 'approval-request-dialog',
            bodyScroll: 'auto',
            dimensions: { width: 560, maxHeightRatio: 0.85, size: 'md' },
        },
    });
}
