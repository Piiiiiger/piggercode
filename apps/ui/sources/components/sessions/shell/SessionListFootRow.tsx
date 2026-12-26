import * as React from 'react';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { PressableSurface } from '@/components/ui/interaction/PressableSurface';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useThemeSkin } from '@/theme/skins/ThemeSkinContext';
import { useIsTablet } from '@/utils/platform/responsive';

/** One of the plain lines that end the session list, in line with the section titles above them. */
export const SessionListFootRow = React.memo(function SessionListFootRow(props: Readonly<{
    testID: string;
    icon: IconName;
    title: string;
    count?: number;
    onPress: () => void;
}>) {
    const { theme } = useUnistyles();
    const skin = useThemeSkin().sessionList;
    const phone = !useIsTablet();
    return (
        <PressableSurface
            testID={props.testID}
            accessibilityLabel={props.count ? `${props.title} (${props.count})` : props.title}
            onPress={props.onPress}
            focusRingRadius={6}
            focusRingPlacement="inside"
            style={[styles.row, skin?.footRow, phone ? styles.rowPhone : null]}
        >
            <Icon name={props.icon} size={15} color={theme.colors.text.tertiary} />
            <Text style={[styles.title, phone ? styles.titlePhone : null]} numberOfLines={1}>{props.title}</Text>
            {props.count ? <Text style={styles.count}>{props.count}</Text> : null}
        </PressableSurface>
    );
});

const styles = StyleSheet.create((theme) => ({
    row: {
        minHeight: 28,
        marginHorizontal: 8,
        paddingHorizontal: 10,
        borderRadius: 6,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    rowPhone: {
        minHeight: 44,
    },
    title: {
        flex: 1,
        minWidth: 0,
        fontSize: 13,
        lineHeight: 20,
        color: theme.colors.text.secondary,
        ...Typography.default(),
    },
    titlePhone: {
        fontSize: 15,
        lineHeight: 22,
    },
    count: {
        flexShrink: 0,
        fontSize: 12,
        lineHeight: 18,
        color: theme.colors.text.tertiary,
        ...Typography.tabular(),
    },
}));
