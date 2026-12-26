import * as React from 'react';
import { Platform, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { AgentIcon } from '@/agents/registry/AgentIcon';
import { AgentTile } from '@/agents/registry/AgentTile';
import type { AgentId } from '@/agents/registry/registryCore';
import { useDesktopWindowDragMouseProps } from '@/components/navigation/desktopWindowChrome/DesktopWindowDragRegion';
import { PageBarLine } from '@/components/navigation/PageBarLine';
import { PHONE_BAR_ICON_ACTION } from '@/components/navigation/shell/barIconAction';
import { WINDOW_BAR_HEIGHT_PX } from '@/components/navigation/shell/desktopChrome/desktopChromeMetrics';
import { useNarrowWindowControlsInsetPx } from '@/components/navigation/shell/desktopChrome/useNarrowWindowControlsInsetPx';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { IconAction } from '@/components/ui/buttons/IconAction';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useSetting } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { usePageSkin } from '@/theme/skins/ThemeSkinContext';
import type { ThemeSkinLabel, ThemeSkinTile } from '@/theme/skins/themeSkin';
import { useIsTablet } from '@/utils/platform/responsive';

import { resolveOptionalSessionScreenTestId, useSessionScreenTestIdsEnabled } from './sessionScreenTestIds';

const PHONE_BAR_HEIGHT_PX = 46;
const LEADING_INSET_PX = 20;
const PHONE_LEADING_INSET_PX = 16;
/** The back arrow brings its own room. */
const BACK_LEADING_INSET_PX = 4;

export type SessionHeaderViewProps = Readonly<{
    title: string;
    /** The project it works in; a phone's bar has no room for it. */
    subtitle?: string;
    subtitleEllipsizeMode?: 'head' | 'tail';
    badges?: ReadonlyArray<string>;
    /** Only where there is a page to go back to: beside a sidebar there is none. */
    onBackPress?: () => void;
    avatarId?: string;
    agentId?: AgentId | null;
    flavor?: string | null;
    isConnected?: boolean;
    rightElement?: React.ReactNode;
}>;

/** The one bar over a session: what it is and where it works, then what can be done with it. */
export const SessionHeaderView = React.memo(function SessionHeaderView(props: SessionHeaderViewProps): React.ReactElement {
    const { theme } = useUnistyles();
    const insets = useSafeAreaInsets();
    const phone = !useIsTablet();
    const dragProps = useDesktopWindowDragMouseProps();
    const windowControlsInsetPx = useNarrowWindowControlsInsetPx();
    const testIdsEnabled = useSessionScreenTestIdsEnabled();
    const testId = (id: string) => resolveOptionalSessionScreenTestId(testIdsEnabled, id);
    const page = usePageSkin();
    const session = page?.sessionBar;
    const identity = useSessionHeaderIdentity(props, session?.tile, testId('session-header-tile'));

    const leadingInsetPx = Math.max(
        windowControlsInsetPx,
        props.onBackPress ? BACK_LEADING_INSET_PX : phone ? PHONE_LEADING_INSET_PX : LEADING_INSET_PX,
    );
    return (
        <View
            {...dragProps}
            testID={testId('session-header')}
            style={[
                styles.bar,
                { height: insets.top + (page?.barHeight ?? (phone ? PHONE_BAR_HEIGHT_PX : WINDOW_BAR_HEIGHT_PX)), paddingTop: insets.top, paddingLeft: leadingInsetPx },
                phone ? styles.barPhone : null,
                page?.bar,
                session?.ground?.bar,
            ]}
        >
            <PageBarLine />
            {props.onBackPress ? (
                <IconAction
                    {...PHONE_BAR_ICON_ACTION}
                    testID={testId('session-header-back')}
                    accessibilityLabel={t('common.back')}
                    fills={session?.ground?.fills}
                    onPress={props.onBackPress}
                >
                    <Icon
                        name={Platform.OS === 'ios' ? 'caret-left' : 'arrow-left'}
                        size={ICON_SIZE.md}
                        color={session?.ground?.buttons ?? theme.colors.text.primary}
                    />
                </IconAction>
            ) : null}
            {identity ? <View style={[styles.identity, page?.barStart]} testID={testId('session-header-avatar')}>{identity}</View> : null}
            <View style={[styles.name, page?.barName]}>
                <Text
                    accessibilityRole="header"
                    numberOfLines={1}
                    ellipsizeMode="tail"
                    style={[styles.title, phone ? styles.titlePhone : null, page?.barTitle, session?.ground ? { color: session.ground.title } : null]}
                >
                    {props.title}
                </Text>
                {props.subtitle && !phone ? (
                    <SessionHeaderSubtitle
                        testID={testId('session-header-project')}
                        text={props.subtitle}
                        ellipsizeMode={props.subtitleEllipsizeMode ?? 'tail'}
                        label={session?.label}
                    />
                ) : null}
                {props.badges?.map((badge, index) => (
                    <View key={`${badge}:${index}`} style={styles.badge} testID={testId(`session-header-badge:${index}`)}>
                        <Text numberOfLines={1} style={styles.badgeText}>{badge}</Text>
                    </View>
                ))}
            </View>
            <View style={page?.barEnd}>{props.rightElement}</View>
        </View>
    );
});

/**
 * What leads the title is the user's choice, or the agent on its tile in a skin that shows agents that way. A logo
 * without a known agent shows nothing rather than another mark.
 */
function useSessionHeaderIdentity(
    props: Pick<SessionHeaderViewProps, 'avatarId' | 'agentId' | 'flavor' | 'isConnected'>,
    tile: ThemeSkinTile | null | undefined,
    tileTestID: string | undefined,
): React.ReactElement | null {
    const mode = useSetting('sessionHeaderIdentityDisplay');
    if (tile) return props.agentId ? <AgentTile testID={tileTestID} agentId={props.agentId} tile={tile} /> : null;
    if (mode === 'agentLogo') return props.agentId ? <AgentIcon agentId={props.agentId} size={ICON_SIZE.sm} /> : null;
    if (mode !== 'avatar' || !props.avatarId) return null;
    return <Avatar id={props.avatarId} size={22} monochrome={props.isConnected === false} flavor={props.agentId ?? props.flavor} />;
}

/** A path loses its start, not its last folder. The web cuts at the start only of text that runs right to left. */
function SessionHeaderSubtitle(props: Readonly<{ text: string; ellipsizeMode: 'head' | 'tail'; label?: ThemeSkinLabel; testID?: string }>) {
    const { label } = props;
    return (
        <View testID={props.testID} style={[styles.project, label?.box]}>
            {props.ellipsizeMode === 'head' && Platform.OS === 'web' ? (
                <Text numberOfLines={1} style={[styles.projectText, label?.text, styles.projectHeadWeb]}>
                    <Text style={styles.projectHeadTextWeb}>{props.text}</Text>
                </Text>
            ) : (
                <Text numberOfLines={1} ellipsizeMode={props.ellipsizeMode} style={[styles.projectText, label?.text]}>{props.text}</Text>
            )}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    bar: {
        flexShrink: 0,
        flexDirection: 'row',
        alignItems: 'center',
        // The last button's own room makes up the rest; its glyph stands over the icon rail's.
        paddingRight: 8,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.base,
    },
    barPhone: {
        paddingRight: 7,
    },
    identity: {
        flexShrink: 0,
        marginRight: 8,
    },
    name: {
        flex: 1,
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        marginRight: 10,
    },
    title: {
        flexShrink: 1,
        minWidth: 0,
        fontSize: 14,
        lineHeight: 20,
        color: theme.colors.text.primary,
        ...Typography.default('semiBold'),
    },
    titlePhone: {
        fontSize: 15,
        lineHeight: 22,
    },
    project: {
        flexShrink: 0,
        maxWidth: '45%',
        justifyContent: 'center',
    },
    projectText: {
        fontSize: 13,
        lineHeight: 20,
        color: theme.colors.text.tertiary,
        ...Typography.default(),
    },
    projectHeadWeb: {
        writingDirection: 'rtl' as const,
        textAlign: 'left' as const,
    },
    projectHeadTextWeb: {
        writingDirection: 'ltr' as const,
        unicodeBidi: 'isolate' as const,
    },
    badge: {
        flexShrink: 0,
        borderRadius: 8,
        paddingHorizontal: 8,
        paddingVertical: 2,
        backgroundColor: theme.colors.state.neutral.background,
    },
    badgeText: {
        fontSize: 10,
        lineHeight: 14,
        color: theme.colors.state.neutral.foreground,
        ...Typography.default('semiBold'),
    },
}));
