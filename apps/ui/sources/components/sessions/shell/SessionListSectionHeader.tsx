import * as React from 'react';
import { Platform, Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { ThemeSkinSectionId } from '@/theme/skins/themeSkin';
import { useThemeSkin } from '@/theme/skins/ThemeSkinContext';
import { useIsTablet } from '@/utils/platform/responsive';

const stylesheet = StyleSheet.create(() => ({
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
        flexShrink: 1,
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 7,
    },
    text: {
        flexShrink: 1,
        fontSize: 12,
        lineHeight: 16,
        ...Typography.default(),
    },
    textPhone: {
        fontSize: 13,
        lineHeight: 18,
    },
    strong: {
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
        marginLeft: 'auto',
    },
}));

/**
 * The title of a section of the sidebar's session list: its name, how many it holds, and what acts on it. Pressing
 * it folds the section, where it folds.
 */
export const SessionListSectionHeader = React.memo(function SessionListSectionHeader(props: Readonly<{
    testID: string;
    section: ThemeSkinSectionId;
    title: string;
    count?: number;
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
    const skin = useThemeSkin().sessionList;
    // What the section holds waits for the user.
    const accent = props.section === 'needsYou';
    const section = skin?.sections[props.section];
    const color = section?.titleColor ?? (accent ? theme.colors.text.link : theme.colors.text.tertiary);
    const textStyle = [styles.text, phone ? styles.textPhone : null, accent || section ? styles.strong : null, section?.title, { color }];
    const headerStyle = [styles.header, skin?.header, phone ? styles.headerPhone : null, phone ? skin?.headerPhone : null];
    const label = (
        <>
            <Text style={textStyle} numberOfLines={1}>{props.title}</Text>
            {props.count !== undefined ? <Text style={[textStyle, styles.count, skin?.headerCount]}>{props.count}</Text> : null}
        </>
    );
    const right = props.rightElement ? <View style={[styles.right, skin?.headerEnd]}>{props.rightElement}</View> : null;
    if (!props.onToggle) {
        return (
            <View testID={props.testID} style={headerStyle}>
                <View style={[styles.label, section?.titleBox]}>{label}</View>
                {right}
            </View>
        );
    }
    // The caret shows while the pointer is on the title, and always where there is no pointer or the section is folded.
    const showCaret = !isWeb || phone || hovered || props.collapsed === true;
    return (
        <Pressable
            testID={props.testID}
            style={headerStyle}
            onPress={props.onToggle}
            onHoverIn={isWeb ? () => setHovered(true) : undefined}
            onHoverOut={isWeb ? () => setHovered(false) : undefined}
            accessibilityRole="button"
            accessibilityState={{ expanded: props.collapsed !== true }}
        >
            <View style={[styles.label, section?.titleBox]}>
                {label}
                {showCaret || !skin ? (
                    <View style={showCaret ? null : styles.caretHidden}>
                        <Icon
                            name={props.collapsed ? 'caret-right' : 'caret-down'}
                            size={12}
                            color={color}
                        />
                    </View>
                ) : null}
            </View>
            {right}
        </Pressable>
    );
});
