import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { Icon } from '@/components/ui/icons/Icon';
import type { ScmFailure } from '@/scm/operations/scmFailure';
import { knownScmFailureReasonText } from '@/scm/operations/userFacingErrors';

/** The words an unknown failure came with, unless they are a command's raw output. */
function sanitizeDetails(details: string | undefined): string | null {
    const trimmed = details?.trim();
    if (!trimmed) return null;
    if (trimmed.includes('\n')) {
        return null;
    }
    if (/(^|\s)(fatal:|error:|remote:|hint:|usage:)/i.test(trimmed)) {
        return null;
    }
    return trimmed.length > 220 ? `${trimmed.slice(0, 220)}…` : trimmed;
}

export function SourceControlUnavailableState(props: {
    /** What failed, or the sentence that says it where the caller has one already. */
    failure: ScmFailure | string;
    onRetry?: () => void;
}): React.ReactElement {
    const { theme } = useUnistyles();
    const { failure } = props;
    const reason = typeof failure === 'string' ? failure : knownScmFailureReasonText(failure);
    const details = reason || typeof failure === 'string' ? null : sanitizeDetails(failure.error);

    return (
        <View
            style={{
                flex: 1,
                justifyContent: 'center',
                alignItems: 'center',
                paddingTop: 40,
                paddingHorizontal: 20,
                gap: 14,
            }}
        >
            <Icon name="warning" size={42} color={theme.colors.text.secondary} />

            <Text
                style={{
                    fontSize: 16,
                    color: theme.colors.text.secondary,
                    textAlign: 'center',
                    ...Typography.default(),
                }}
            >
                {t('common.error')}
            </Text>

            <Text
                style={{
                    fontSize: 14,
                    color: theme.colors.text.secondary,
                    textAlign: 'center',
                    ...Typography.default(),
                }}
            >
                {reason ?? t('errors.tryAgain')}
            </Text>

            {details && (
                <Text
                    style={{
                        fontSize: 12,
                        color: theme.colors.text.secondary,
                        textAlign: 'center',
                        opacity: 0.9,
                        ...Typography.default(),
                    }}
                >
                    {details}
                </Text>
            )}

            {props.onRetry && (
                <View style={{ marginTop: 6 }}>
                    <RoundButton size="normal" title={t('common.retry')} onPress={props.onRetry} />
                </View>
            )}
        </View>
    );
}
