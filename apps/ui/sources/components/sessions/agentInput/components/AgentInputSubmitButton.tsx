import * as React from 'react';
import { Platform } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { PrimaryCircleIconButton } from '@/components/ui/buttons/PrimaryCircleIconButton';
import { Icon } from '@/components/ui/icons/Icon';
import { hapticsLight } from '@/components/ui/theme/haptics';
import { t } from '@/text';

/** The touch target reaches above and below the button's box. */
const SUBMIT_HIT_SLOP = { top: 5, bottom: 10, left: 0, right: 0 } as const;

const stylesheet = StyleSheet.create(() => ({
    button: {
        marginHorizontal: 8,
    },
}));

export const AgentInputSubmitButton = React.memo(function AgentInputSubmitButton(props: Readonly<{
    testID: string;
    sessionId?: string;
    submitAccessibilityLabel?: string;
    disabled: boolean;
    isSending?: boolean;
    hasSendableContent: boolean;
    onSend: () => void;
}>) {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const submitPress = React.useCallback(() => {
        hapticsLight();
        if (props.hasSendableContent) {
            props.onSend();
        }
    }, [props.hasSendableContent, props.onSend]);

    return (
        <PrimaryCircleIconButton
            testID={props.testID}
            active={props.hasSendableContent || props.isSending === true}
            loading={props.isSending}
            disabled={props.disabled}
            accessibilityLabel={props.submitAccessibilityLabel ?? (props.sessionId ? t('common.send') : t('newSession.title'))}
            accessibilityHint={props.hasSendableContent ? undefined : t('session.inputPlaceholder')}
            accessibilityState={{
                disabled: Boolean(props.disabled),
            }}
            hitSlop={SUBMIT_HIT_SLOP}
            onPress={submitPress}
            style={styles.button}
        >
            <Icon
                name="arrow-up"
                size={16}
                color={theme.colors.button.primary.tint}
                style={{ marginTop: Platform.OS === 'web' ? 2 : 0 }}
            />
        </PrimaryCircleIconButton>
    );
});
