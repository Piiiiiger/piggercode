import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { CopiedPill } from '@/components/ui/copy/CopiedPill';
import { Text, TextInput } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { t } from '@/text';
import { setClipboardStringSafe } from '@/utils/ui/clipboard';

const stylesheet = StyleSheet.create((theme) => ({
    pane: {
        flex: 1,
        minHeight: 0,
        backgroundColor: theme.colors.surface.base,
    },
    text: {
        flex: 1,
        paddingVertical: 16,
        paddingHorizontal: 20,
        fontSize: 13,
        lineHeight: 22,
        textAlignVertical: 'top',
        color: theme.colors.text.primary,
        ...Typography.mono(),
    },
    foot: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 8,
        paddingVertical: 10,
        paddingHorizontal: 16,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.border.default,
    },
    hint: {
        flexGrow: 1,
        flexShrink: 1,
        minWidth: 180,
        fontSize: 12,
        lineHeight: 18,
        color: theme.colors.text.secondary,
    },
}));

export type ProjectMapTextPaneProps = Readonly<{
    text: string;
    /** What to do with the changed text. Without it the text is only there to read and copy. */
    onApply?: (text: string) => void;
    onClose: () => void;
}>;

/** The words of the map's file, to change, or an earlier version of them to read and copy. */
export function ProjectMapTextPane(props: ProjectMapTextPaneProps) {
    const { onApply, onClose } = props;
    const styles = stylesheet;
    const [text, setText] = React.useState(props.text);
    const [copied, setCopied] = React.useState(false);
    return (
        <View testID="project-map-text-pane" style={styles.pane}>
            <TextInput
                testID="project-map-text"
                accessibilityLabel={t('projectMap.asText')}
                multiline
                editable={onApply !== undefined}
                autoCapitalize="none"
                autoCorrect={false}
                spellCheck={false}
                value={text}
                onChangeText={setText}
                style={styles.text}
            />
            <View style={styles.foot}>
                <Text style={styles.hint}>{t(onApply ? 'projectMap.text.hint' : 'projectMap.text.earlierHint')}</Text>
                <CopiedPill visible={copied} />
                <ToolbarButton
                    testID="project-map-text-copy"
                    size="md"
                    label={t('projectMap.text.copy')}
                    onPress={() => {
                        void setClipboardStringSafe(text).then((done) => {
                            setCopied(done);
                            if (!done) Modal.alert(t('common.error'), t('items.failedToCopyToClipboard'));
                        });
                    }}
                />
                <ToolbarButton
                    testID="project-map-text-close"
                    size="md"
                    label={t(onApply ? 'projectMap.text.cancel' : 'projectMap.text.close')}
                    onPress={onClose}
                />
                {onApply ? (
                    <ToolbarButton
                        testID="project-map-text-apply"
                        size="md"
                        tone="primary"
                        label={t('projectMap.text.apply')}
                        onPress={() => onApply(text)}
                    />
                ) : null}
            </View>
        </View>
    );
}
