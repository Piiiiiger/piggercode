import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { PressableSurface } from '@/components/ui/interaction/PressableSurface';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

const KEYS = [
    { id: 'escape', label: 'Esc', data: '\u001b' },
    { id: 'ctrl-c', label: 'Ctrl+C', data: '\u0003' },
    { id: 'ctrl-d', label: 'Ctrl+D', data: '\u0004' },
    { id: 'enter', label: 'Enter', data: '\r' },
] as const;

const KEY_RADIUS_PX = 8;

/** Under a terminal on a touch screen: the keys its keyboard does not have, and pasting. */
export const EmbeddedTerminalQuickKeys = React.memo(function EmbeddedTerminalQuickKeys(props: Readonly<{
    disabled: boolean;
    onKey: (data: string) => void;
    onPaste: () => void;
    testIdPrefix?: string | null;
}>) {
    const { onKey } = props;
    const renderKey = (id: string, label: string, onPress: () => void) => (
        <PressableSurface
            key={id}
            testID={props.testIdPrefix ? `${props.testIdPrefix}-key-${id}` : undefined}
            accessibilityLabel={label}
            disabled={props.disabled}
            onPress={onPress}
            keepsFocus
            focusRingRadius={KEY_RADIUS_PX}
            style={[styles.key, props.disabled ? styles.keyDisabled : null]}
        >
            <Text style={styles.label} numberOfLines={1}>{label}</Text>
        </PressableSurface>
    );
    return (
        <View testID={props.testIdPrefix ? `${props.testIdPrefix}-keys` : undefined} style={styles.row}>
            {KEYS.map((key) => renderKey(key.id, key.label, () => onKey(key.data)))}
            {renderKey('paste', t('common.paste'), props.onPaste)}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    row: {
        flexShrink: 0,
        flexDirection: 'row',
        gap: 6,
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderTopWidth: 1,
        borderTopColor: theme.colors.border.default,
        backgroundColor: theme.colors.background.canvas,
    },
    key: {
        flex: 1,
        minWidth: 0,
        height: 40,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: KEY_RADIUS_PX,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.base,
    },
    keyDisabled: {
        opacity: 0.5,
    },
    label: {
        fontSize: 13,
        lineHeight: 18,
        color: theme.colors.text.primary,
        ...Typography.default(),
    },
}));
