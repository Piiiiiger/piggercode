import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { useTemporaryCopyFeedback } from '@/components/ui/copy/useTemporaryCopyFeedback';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { setClipboardStringSafe } from '@/utils/ui/clipboard';

/**
 * A sign-in link the person opens themselves, in the browser, profile or device of their choice: shown in full
 * and copied on request. Sign-in screens never open a browser on their own.
 */
export const ConnectedServiceSignInLink = React.memo(function ConnectedServiceSignInLink(props: Readonly<{
  url: string;
  /** Prefix of the test ids of the link (`.url`) and of the copy button (`.copyButton`). */
  testID: string;
}>) {
  const { url } = props;
  const { markCopied, isCopied, clearCopiedFeedback } = useTemporaryCopyFeedback();

  const copy = React.useCallback(async () => {
    if (await setClipboardStringSafe(url)) markCopied();
    else clearCopiedFeedback();
  }, [clearCopiedFeedback, markCopied, url]);

  return (
    <View style={styles.block}>
      <Text testID={`${props.testID}.url`} selectable style={styles.url}>
        {url}
      </Text>
      <RoundButton
        testID={`${props.testID}.copyButton`}
        size="normal"
        title={isCopied() ? t('common.copied') : t('connectedServices.oauthLoopback.copyLink')}
        onPress={copy}
      />
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  block: {
    gap: 12,
  },
  url: {
    color: theme.colors.text.primary,
  },
}));
