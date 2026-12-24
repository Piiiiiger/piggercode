import * as React from 'react';
import { Platform, Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useIsTablet } from '@/utils/platform/responsive';

const stylesheet = StyleSheet.create((theme) => ({
    header: {
        minHeight: 28,
        marginTop: 6,
        marginHorizontal: 8,
        paddingHorizontal: 10,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    // A phone folds a section with a finger.
    headerPhone: {
        minHeight: 40,
    },
    label: {
        flex: 1,
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 7,
    },
    text: {
        flexShrink: 1,
        fontSize: 12,
        lineHeight: 16,
        color: theme.colors.text.tertiary,
        ...Typography.default(),
    },
    textPhone: {
        fontSize: 13,
        lineHeight: 18,
    },
    accent: {
        color: theme.colors.text.link,
        ...Typography.default('semiBold'),
    },
    count: {
        flexShrink: 0,
        ...Typography.tabular(),
    },
    caretHidden: {
        opacity: 0,
    },
    right: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        flexShrink: 0,
    },
}));

/**
 * The title of a section of the sidebar's session list: its name, how many it holds, and what acts on it. Pressing
 * it folds the section, where it folds.
 */
export const SessionListSectionHeader = React.memo(function SessionListSectionHeader(props: Readonly<{
    testID: string;
    title: string;
    count?: number;
    /** `accent`: what the section holds waits for the user. */
    tone?: 'quiet' | 'accent';
    collapsed?: boolean;
    /** Absent for a section that does not fold. */
    onToggle?: () => void;
    rightElement?: React.ReactNode;
}>) {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const phone = !useIsTablet();
    const isWeb = Platform.OS === 'web';
    const [hovered, setHovered] = React.useState(false);
    const accent = props.tone === 'accent';
    const textStyle = [styles.text, phone ? styles.textPhone : null, accent ? styles.accent : null];
    const label = (
        <>
            <Text style={textStyle} numberOfLines={1}>{props.title}</Text>
            {props.count !== undefined ? <Text style={[textStyle, styles.count]}>{props.count}</Text> : null}
        </>
    );
    const right = props.rightElement ? <View style={styles.right}>{props.rightElement}</View> : null;
    if (!props.onToggle) {
        return (
            <View testID={props.testID} style={[styles.header, phone ? styles.headerPhone : null]}>
                <View style={styles.label}>{label}</View>
                {right}
            </View>
        );
    }
    // The caret shows while the pointer is on the title, and always where there is no pointer or the section is folded.
    const showCaret = !isWeb || phone || hovered || props.collapsed === true;
    return (
        <Pressable
            testID={props.testID}
            style={[styles.header, phone ? styles.headerPhone : null]}
            onPress={props.onToggle}
            onHoverIn={isWeb ? () => setHovered(true) : undefined}
            onHoverOut={isWeb ? () => setHovered(false) : undefined}
            accessibilityRole="button"
            accessibilityState={{ expanded: props.collapsed !== true }}
        >
            <View style={styles.label}>
                {label}
                <View style={showCaret ? null : styles.caretHidden}>
                    <Icon
                        name={props.collapsed ? 'caret-right' : 'caret-down'}
                        size={12}
                        color={accent ? theme.colors.text.link : theme.colors.text.tertiary}
                    />
                </View>
            </View>
            {right}
        </Pressable>
    );
});
