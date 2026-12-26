import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { IconAction, type IconActionProps } from '@/components/ui/buttons/IconAction';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon } from '@/components/ui/icons/Icon';
import { PressableSurface } from '@/components/ui/interaction/PressableSurface';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useSessionBarSkin } from '@/theme/skins/ThemeSkinContext';

import type { SessionAuditSwitch } from './useSessionAuditSwitch';

const ACTIVITY_RADIUS_PX = 8;

/** The audit discussion in a session's bar: its switch, and in words what it is at while one runs or waits for the user. */
export const SessionAuditToolbarControl = React.memo(function SessionAuditToolbarControl(
    props: Pick<IconActionProps, 'size' | 'hitSlop'> & Readonly<{
        audit: SessionAuditSwitch;
        glyphSize: number;
        /** A phone's bar has room for the shield alone. */
        iconOnly: boolean;
        onOpenAuditPanel: (() => void) | null;
    }>,
) {
    const { theme } = useUnistyles();
    const { audit, onOpenAuditPanel } = props;
    const ground = useSessionBarSkin()?.ground;
    const waitsForUser = audit.activity === 'awaitingUser';
    const color = ground?.buttons ?? (waitsForUser
        ? theme.colors.text.link
        : audit.enabled ? theme.colors.text.primary : theme.colors.text.secondary);

    return (
        <View style={styles.row}>
            {audit.activity && !props.iconOnly ? (
                <PressableSurface
                    testID="session-native-terminal-audit-activity"
                    accessibilityLabel={audit.label}
                    disabled={!onOpenAuditPanel}
                    onPress={onOpenAuditPanel ?? undefined}
                    focusRingRadius={ACTIVITY_RADIUS_PX}
                    fills={ground?.fills}
                    style={styles.activity}
                >
                    <Text numberOfLines={1} style={[styles.activityText, waitsForUser ? styles.activityWaiting : null, ground ? { color: ground.buttons } : null]}>
                        {audit.label}
                    </Text>
                </PressableSurface>
            ) : null}
            <IconAction
                size={props.size}
                hitSlop={props.hitSlop}
                fills={ground?.fills}
                testID="session-native-terminal-audit-toggle"
                accessibilityLabel={audit.label}
                accessibilityState={{ selected: audit.enabled, busy: audit.switching }}
                onPress={audit.toggle}
            >
                {audit.switching
                    ? <ActivitySpinner size="small" color={color} />
                    : <Icon name="shield-check" size={props.glyphSize} weight={audit.enabled ? 'fill' : 'regular'} color={color} />}
            </IconAction>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    row: {
        flexShrink: 0,
        flexDirection: 'row',
        alignItems: 'center',
    },
    activity: {
        height: 28,
        justifyContent: 'center',
        paddingHorizontal: 8,
        borderRadius: ACTIVITY_RADIUS_PX,
    },
    activityText: {
        fontSize: 12,
        lineHeight: 18,
        color: theme.colors.text.secondary,
        ...Typography.default(),
    },
    activityWaiting: {
        color: theme.colors.text.link,
        ...Typography.default('semiBold'),
    },
}));
