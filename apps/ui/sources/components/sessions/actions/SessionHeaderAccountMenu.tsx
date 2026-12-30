import * as React from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { AGENTS_CORE, resolveAgentIdFromSessionMetadata } from '@piggercode/agents';
import type { ConnectedServiceId } from '@piggercode/protocol';

import { resolveAgentIdFromFlavor } from '@/agents/catalog/catalog';
import { listSessionAccounts, type SessionAccount } from '@/components/sessions/actions/listSessionAccounts';
import { ConnectedServiceQuotaBadgesView } from '@/components/settings/connectedServices/ConnectedServiceQuotaBadgesView';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { PressableSurface } from '@/components/ui/interaction/PressableSurface';
import { Item } from '@/components/ui/lists/Item';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useConnectedServiceQuotaBadges } from '@/hooks/server/connectedServices/useConnectedServiceQuotaBadges';
import {
    formatAgyLowestRemainingPercent,
    useMachineAgyAccounts,
} from '@/hooks/server/connectedServices/useMachineAgyAccounts';
import { Modal } from '@/modal';
import {
    agyAccountLabel,
    resolveAgyAccountRemark,
} from '@/sync/domains/connectedServices/agyAccountLabel';
import {
    readAgyAccountAssignment,
    readAgyAccountId,
} from '@/sync/domains/connectedServices/agyAccountSwitch';
import { connectedServiceProfileKey } from '@/sync/domains/connectedServices/connectedServiceProfilePreferences';
import {
    readActiveTerminalConnectedSelection,
    readTerminalAccountAssignment,
    resolveTerminalConnectedProfileLabel,
} from '@/sync/domains/connectedServices/terminalAccountSwitch';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { getSessionStorageKind } from '@/sync/domains/session/sessionStorageKind';
import { useProfile, useSession, useSetting } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { assignAgySessionAccount, type SessionAccountAssignResult } from '@/sync/ops/agyAccountSwitch';
import { readDisplayMachineTargetForSession } from '@/sync/ops/sessionMachineTarget';
import { assignTerminalSessionAccount } from '@/sync/ops/terminalAccountSwitch';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { t } from '@/text';
import { useSessionBarSkin } from '@/theme/skins/ThemeSkinContext';
import { fireAndForget } from '@/utils/system/fireAndForget';

const EMPTY_ITEMS: readonly DropdownMenuItem[] = [];
const EMPTY_ACCOUNTS: readonly SessionAccount[] = [];
const EMPTY_QUOTA_REQUEST_PROFILES: ReadonlyArray<{
    serviceId: ConnectedServiceId;
    profileId: string;
    credentialHealthStatus?: unknown;
}> = [];
const NOOP_SELECT = (): boolean => false;
const UNAVAILABLE_ACCOUNT_MENU_MODEL: SessionAccountMenuModel = Object.freeze({
    available: false,
    pillLabel: '',
    selectedId: '',
    items: EMPTY_ITEMS,
    saving: false,
    onSelectItem: NOOP_SELECT,
});

export type SessionAccountMenuModel = Readonly<{
    available: boolean;
    pillLabel: string;
    selectedId: string;
    items: readonly DropdownMenuItem[];
    saving: boolean;
    onSelectItem: (itemId: string) => boolean;
}>;

export function useSessionAccountMenuModel(params: Readonly<{
    sessionId: string;
    session?: Session | SessionListRenderableSession | null;
    serverId?: string | null;
    enabled?: boolean;
}>): SessionAccountMenuModel {
    const enabled = params.enabled !== false;
    const { theme } = useUnistyles();
    const router = useRouter();
    const storedSession = useSession(enabled ? params.sessionId : '');
    const liveSession = enabled ? (storedSession ?? params.session ?? null) : null;
    const [saving, setSaving] = React.useState(false);

    React.useEffect(() => {
        if (!enabled || storedSession !== null || !params.sessionId) return;
        try {
            const syncInstance = getSyncSingleton() as {
                ensureSessionVisibleForMessageRoute?: (
                    sessionId: string,
                    options?: { serverId?: string },
                ) => Promise<unknown>;
            } | null;
            if (typeof syncInstance?.ensureSessionVisibleForMessageRoute !== 'function') return;
            fireAndForget(
                syncInstance.ensureSessionVisibleForMessageRoute(
                    params.sessionId,
                    params.serverId ? { serverId: params.serverId } : undefined,
                ),
                { tag: 'useSessionAccountMenuModel.hydrateSession' },
            );
        } catch {
            // Ignore in isolated unit tests without an initialized sync singleton.
        }
    }, [enabled, params.serverId, params.sessionId, storedSession]);

    const canMutateSession = liveSession !== null && (
        !liveSession.accessLevel
        || liveSession.accessLevel === 'edit'
        || liveSession.accessLevel === 'admin'
    );
    const isDirectLinkedSession = liveSession ? getSessionStorageKind(liveSession) === 'direct' : false;

    const resolvedAgentId = liveSession
        ? (resolveAgentIdFromSessionMetadata(liveSession.metadata)
            ?? resolveAgentIdFromFlavor(liveSession.metadata?.flavor ?? null))
        : null;
    const isAgy = resolvedAgentId === 'agy';
    const isTerminalConnectedAgent = resolvedAgentId === 'codex' || resolvedAgentId === 'claude';
    const isLegacyRunningChatSession = !isAgy
        && liveSession?.active === true
        && (liveSession.metadata as { nativeTerminal?: boolean } | null | undefined)?.nativeTerminal !== true;

    const machineId = React.useMemo(() => {
        if (!enabled || !liveSession) return null;
        const displayMachineId = readDisplayMachineTargetForSession({
            sessionId: params.sessionId,
            metadata: liveSession.metadata,
        })?.machineId;
        if (typeof displayMachineId === 'string' && displayMachineId.trim()) {
            return displayMachineId.trim();
        }
        const rawMetaMachineId = liveSession.metadata?.machineId;
        return typeof rawMetaMachineId === 'string' && rawMetaMachineId.trim()
            ? rawMetaMachineId.trim()
            : null;
    }, [enabled, liveSession, params.sessionId]);

    const agyAccounts = useMachineAgyAccounts(
        machineId,
        enabled && canMutateSession && !isDirectLinkedSession && !isLegacyRunningChatSession && isAgy,
    );
    const orderedAgyAccounts = React.useMemo(
        () => [...agyAccounts].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0)),
        [agyAccounts],
    );
    const accountProfile = useProfile();
    const connectedServicesProfileLabelByKey = useSetting('connectedServicesProfileLabelByKey');
    const connectedServicesProfilePriorityByKey = useSetting('connectedServicesProfilePriorityByKey');

    const sessionAccounts = React.useMemo(() => (enabled && isTerminalConnectedAgent && resolvedAgentId
        ? listSessionAccounts({
            agentId: resolvedAgentId,
            connectedServicesV2: accountProfile?.connectedServicesV2 ?? [],
            labelsByKey: connectedServicesProfileLabelByKey,
            prioritiesByKey: connectedServicesProfilePriorityByKey,
        })
        : EMPTY_ACCOUNTS
    ), [
        accountProfile?.connectedServicesV2,
        connectedServicesProfileLabelByKey,
        connectedServicesProfilePriorityByKey,
        enabled,
        isTerminalConnectedAgent,
        resolvedAgentId,
    ]);

    const quotaRequestProfiles = React.useMemo(
        () => (sessionAccounts.length === 0
            ? EMPTY_QUOTA_REQUEST_PROFILES
            : sessionAccounts.map(({ serviceId, option }) => ({
                serviceId,
                profileId: option.profileId,
                credentialHealthStatus: option.status,
            }))),
        [sessionAccounts],
    );
    const quotaBadgesByKey = useConnectedServiceQuotaBadges(quotaRequestProfiles);

    const activeAgyAccountId = React.useMemo(() => readAgyAccountId(liveSession?.metadata), [liveSession?.metadata]);
    const agyAssignment = React.useMemo(() => readAgyAccountAssignment(liveSession?.metadata), [liveSession?.metadata]);

    const terminalAssignment = React.useMemo(
        () => readTerminalAccountAssignment(liveSession?.metadata),
        [liveSession?.metadata],
    );
    const activeTerminalSelection = React.useMemo(
        () => (isTerminalConnectedAgent && resolvedAgentId
            ? readActiveTerminalConnectedSelection(liveSession?.metadata, resolvedAgentId)
            : null),
        [isTerminalConnectedAgent, liveSession?.metadata, resolvedAgentId],
    );

    const labelForAgyAccount = React.useCallback((account: Readonly<{
        accountId: string;
        accountEntry?: string;
        email?: string | null;
    }>): string => {
        const remark = resolveAgyAccountRemark({
            labelsByKey: connectedServicesProfileLabelByKey,
            machineId,
            accountId: account.accountId,
            accountEntry: account.accountEntry,
        });
        return agyAccountLabel({
            accountId: account.accountId,
            email: account.email,
            label: remark,
        });
    }, [connectedServicesProfileLabelByKey, machineId]);

    const labelForAgyId = React.useCallback((id: string): string => {
        const match = agyAccounts.find((account) => account.accountId === id);
        return match ? labelForAgyAccount(match) : labelForAgyAccount({ accountId: id });
    }, [agyAccounts, labelForAgyAccount]);

    const labelForTerminalProfile = React.useCallback((serviceId: ConnectedServiceId | null, profileId: string): string => {
        return resolveTerminalConnectedProfileLabel({
            connectedServicesV2: accountProfile?.connectedServicesV2,
            labelsByKey: connectedServicesProfileLabelByKey,
            serviceId,
            profileId,
        });
    }, [accountProfile?.connectedServicesV2, connectedServicesProfileLabelByKey]);

    const handleAssignResult = React.useCallback((result: SessionAccountAssignResult) => {
        if (result === 'unsupported') {
            Modal.alert(t('common.error'), t('terminalEmbedded.agyAccount.needsUpdate'));
        } else if (result === 'failed') {
            Modal.alert(t('common.error'), t('sessionInfo.accountSwitchFailed'));
        }
    }, []);

    const onSelectItem = React.useCallback((itemId: string): boolean => {
        if (!liveSession) return false;
        if (itemId === 'agy:manage') {
            router.push('/settings/connected-services');
            return true;
        }
        if (itemId.startsWith('terminal:manage:')) {
            const agent = itemId.slice('terminal:manage:'.length) as 'codex' | 'claude';
            router.push({
                pathname: '/settings/connected-services/[serviceId]',
                params: { serviceId: AGENTS_CORE[agent].connectedServices.subscriptionServiceId },
            } as any);
            return true;
        }

        if (isAgy && itemId.startsWith('agy:')) {
            const nextAssignment = itemId === 'agy:auto'
                ? ({ v: 1, mode: 'auto', assignedAtMs: Date.now() } as const)
                : ({ v: 1, mode: 'account', accountId: itemId.slice('agy:'.length), assignedAtMs: Date.now() } as const);
            setSaving(true);
            fireAndForget((async () => {
                try {
                    const result = await assignAgySessionAccount({
                        sessionId: params.sessionId,
                        ...(params.serverId ? { serverId: params.serverId } : {}),
                        active: liveSession.active === true,
                        assignment: nextAssignment,
                    });
                    handleAssignResult(result);
                } finally {
                    setSaving(false);
                }
            })(), { tag: 'SessionHeaderAccountMenu.assignAgy' });
            return true;
        }

        if (isTerminalConnectedAgent && resolvedAgentId && itemId.startsWith('terminal:')) {
            let nextAssignment:
                | { v: 1; mode: 'auto'; assignedAtMs: number }
                | { v: 1; mode: 'profile'; serviceId: ConnectedServiceId; profileId: string; assignedAtMs: number };

            if (itemId === 'terminal:auto') {
                nextAssignment = { v: 1, mode: 'auto', assignedAtMs: Date.now() };
            } else if (itemId.startsWith('terminal:profile:')) {
                const rest = itemId.slice('terminal:profile:'.length);
                const sep = rest.indexOf(':');
                if (sep <= 0) return false;
                const serviceId = rest.slice(0, sep) as ConnectedServiceId;
                const profileId = rest.slice(sep + 1);
                nextAssignment = { v: 1, mode: 'profile', serviceId, profileId, assignedAtMs: Date.now() };
            } else {
                return false;
            }

            setSaving(true);
            fireAndForget((async () => {
                try {
                    const result = await assignTerminalSessionAccount({
                        sessionId: params.sessionId,
                        ...(params.serverId ? { serverId: params.serverId } : {}),
                        active: liveSession.active === true,
                        agentId: resolvedAgentId,
                        assignment: nextAssignment,
                    });
                    handleAssignResult(result);
                } finally {
                    setSaving(false);
                }
            })(), { tag: 'SessionHeaderAccountMenu.assignTerminal' });
            return true;
        }

        return false;
    }, [handleAssignResult, isAgy, isTerminalConnectedAgent, liveSession, params.serverId, params.sessionId, resolvedAgentId, router]);

    return React.useMemo<SessionAccountMenuModel>(() => {
        if (
            !enabled
            || !liveSession
            || !canMutateSession
            || isDirectLinkedSession
            || isLegacyRunningChatSession
            || (!isAgy && !isTerminalConnectedAgent)
        ) {
            return UNAVAILABLE_ACCOUNT_MENU_MODEL;
        }

        if (isAgy && agyAccounts.length === 0 && !activeAgyAccountId && !agyAssignment) {
            return UNAVAILABLE_ACCOUNT_MENU_MODEL;
        }

        let pillLabel: string;
        let selectedId: string;
        const items: DropdownMenuItem[] = [];

        if (isAgy) {
            const isAutoAssigned = agyAssignment?.mode !== 'account';
            if (liveSession.active) {
                const displayId = activeAgyAccountId ?? (agyAssignment?.mode === 'account' ? agyAssignment.accountId : null);
                pillLabel = isAutoAssigned
                    ? (displayId ? t('sessionInfo.sessionAccountAutoPrefix', { account: labelForAgyId(displayId) }) : t('sessionInfo.accountAuto'))
                    : labelForAgyId(displayId ?? agyAssignment.accountId);
            } else if (agyAssignment?.mode === 'account') {
                pillLabel = labelForAgyId(agyAssignment.accountId);
            } else if (agyAssignment?.mode === 'auto') {
                pillLabel = t('sessionInfo.accountAuto');
            } else {
                pillLabel = activeAgyAccountId
                    ? t('sessionInfo.sessionAccountAutoPrefix', { account: labelForAgyId(activeAgyAccountId) })
                    : t('sessionInfo.accountAuto');
            }

            selectedId = agyAssignment?.mode === 'account' ? `agy:${agyAssignment.accountId}` : 'agy:auto';

            items.push({
                id: 'agy:auto',
                testID: 'session-header-account-item:auto',
                title: t('sessionInfo.accountAuto'),
                subtitle: t('sessionInfo.accountAutoSubtitle'),
                icon: (
                    <Icon
                        name={isAutoAssigned ? 'check-circle' : 'circle'}
                        size={ICON_SIZE.sm}
                        color={theme.colors.accent.blue}
                    />
                ),
            });

            const agyTitleCounts = new Map<string, number>();
            for (const account of orderedAgyAccounts) {
                const title = labelForAgyAccount(account);
                agyTitleCounts.set(title, (agyTitleCounts.get(title) ?? 0) + 1);
            }

            for (const account of orderedAgyAccounts) {
                const isSelected = agyAssignment?.mode === 'account' && agyAssignment.accountId === account.accountId;
                const title = labelForAgyAccount(account);
                const pct = formatAgyLowestRemainingPercent(account);
                const prio = account.priority ?? 0;
                const prioBadge = prio !== 0 ? t('connectedServices.overview.priorityBadge', { priority: String(prio) }) : null;
                const duplicateTitle = (agyTitleCounts.get(title) ?? 0) > 1;
                const disambiguator = duplicateTitle && account.email && account.email !== title ? account.email : null;
                const subtitleParts = [
                    disambiguator,
                    prioBadge,
                    pct ? t('connectedServices.quota.remaining', { percent: pct }) : null,
                ].filter(Boolean);
                const subtitle = subtitleParts.length > 0 ? subtitleParts.join(' · ') : undefined;
                items.push({
                    id: `agy:${account.accountId}`,
                    testID: `session-header-account-item:${account.accountId}`,
                    title,
                    subtitle,
                    icon: (
                        <Icon
                            name={isSelected ? 'check-circle' : 'circle'}
                            size={ICON_SIZE.sm}
                            color={theme.colors.accent.blue}
                        />
                    ),
                });
            }

            if (agyAccounts.length === 0) {
                const fallbackId = agyAssignment?.mode === 'account' ? agyAssignment.accountId : activeAgyAccountId;
                if (fallbackId) {
                    items.push({
                        id: `agy:${fallbackId}`,
                        testID: `session-header-account-item:${fallbackId}`,
                        title: labelForAgyId(fallbackId),
                        disabled: true,
                        icon: (
                            <Icon
                                name={agyAssignment?.mode === 'account' ? 'check-circle' : 'circle'}
                                size={ICON_SIZE.sm}
                                color={theme.colors.text.tertiary}
                            />
                        ),
                    });
                }
            }

            items.push({
                id: 'agy:manage',
                testID: 'session-header-account-item:manage',
                title: t('sessionInfo.accountManage'),
                icon: <Icon name="sliders-horizontal" size={ICON_SIZE.sm} color={theme.colors.text.tertiary} />,
            });
        } else {
            const agent = resolvedAgentId as 'codex' | 'claude';
            const runsOnBilledAccount = activeTerminalSelection?.kind === 'profile'
                && activeTerminalSelection.serviceId !== AGENTS_CORE[agent].connectedServices.subscriptionServiceId;
            // Automatic assignment only ever picks a subscription: another account was somebody's choice, here or in the settings.
            const chosenAccount = terminalAssignment?.mode === 'profile' ? terminalAssignment
                : !terminalAssignment && runsOnBilledAccount ? activeTerminalSelection
                    : null;
            const hasAccounts = sessionAccounts.length > 0;
            // Sessions no longer run on the server's own CLI login: with no account chosen, the next start uses
            // automatic selection, or cannot start while there is no account.
            const automaticLabel = hasAccounts
                ? t('sessionInfo.accountAuto')
                : t('connectedServices.authModal.notConnectedTitle');

            if (liveSession.active && activeTerminalSelection?.kind === 'native') {
                // An older session still running on the server's own CLI login, shown as it is until it stops.
                pillLabel = t('sessionInfo.accountNative');
            } else if (liveSession.active && activeTerminalSelection?.kind === 'profile') {
                const profileLabel = labelForTerminalProfile(activeTerminalSelection.serviceId, activeTerminalSelection.profileId);
                pillLabel = (terminalAssignment?.mode === 'profile' || runsOnBilledAccount)
                    ? profileLabel
                    : t('sessionInfo.sessionAccountAutoPrefix', { account: profileLabel });
            } else if (terminalAssignment?.mode === 'profile') {
                pillLabel = labelForTerminalProfile(terminalAssignment.serviceId, terminalAssignment.profileId);
            } else if (terminalAssignment?.mode === 'auto') {
                pillLabel = automaticLabel;
            } else if (activeTerminalSelection?.kind === 'profile') {
                const profileLabel = labelForTerminalProfile(activeTerminalSelection.serviceId, activeTerminalSelection.profileId);
                pillLabel = runsOnBilledAccount
                    ? profileLabel
                    : t('sessionInfo.sessionAccountAutoPrefix', { account: profileLabel });
            } else {
                pillLabel = automaticLabel;
            }

            selectedId = chosenAccount
                ? `terminal:profile:${chosenAccount.serviceId}:${chosenAccount.profileId}`
                : hasAccounts
                    ? 'terminal:auto'
                    : '';

            if (hasAccounts) {
                items.push({
                    id: 'terminal:auto',
                    testID: 'session-header-account-item:auto',
                    title: t('sessionInfo.accountAuto'),
                    subtitle: t('sessionInfo.accountAutoSubtitle'),
                    icon: (
                        <Icon
                            name={chosenAccount ? 'circle' : 'check-circle'}
                            size={ICON_SIZE.sm}
                            color={theme.colors.accent.blue}
                        />
                    ),
                });
            }

            for (const { serviceId, option, title, subtitle } of sessionAccounts) {
                const isSelected = chosenAccount?.serviceId === serviceId && chosenAccount.profileId === option.profileId;
                const badges = quotaBadgesByKey[connectedServiceProfileKey({ serviceId, profileId: option.profileId })] ?? [];
                items.push({
                    id: `terminal:profile:${serviceId}:${option.profileId}`,
                    testID: `session-header-account-item:${serviceId}:${option.profileId}`,
                    title,
                    subtitle,
                    rightElement: badges.length > 0 ? <ConnectedServiceQuotaBadgesView badges={badges} /> : undefined,
                    icon: (
                        <Icon
                            name={isSelected ? 'check-circle' : 'circle'}
                            size={ICON_SIZE.sm}
                            color={theme.colors.accent.blue}
                        />
                    ),
                });
            }

            items.push({
                id: `terminal:manage:${agent}`,
                testID: 'session-header-account-item:manage',
                title: t('sessionInfo.accountManage'),
                icon: <Icon name="sliders-horizontal" size={ICON_SIZE.sm} color={theme.colors.text.tertiary} />,
            });
        }

        return {
            available: true,
            pillLabel,
            selectedId,
            items,
            saving,
            onSelectItem,
        };
    }, [
        activeAgyAccountId,
        activeTerminalSelection,
        agyAccounts,
        agyAssignment,
        canMutateSession,
        enabled,
        isAgy,
        isDirectLinkedSession,
        isLegacyRunningChatSession,
        isTerminalConnectedAgent,
        labelForAgyAccount,
        labelForAgyId,
        labelForTerminalProfile,
        liveSession,
        onSelectItem,
        orderedAgyAccounts,
        quotaBadgesByKey,
        resolvedAgentId,
        saving,
        sessionAccounts,
        terminalAssignment,
        theme.colors.accent.blue,
        theme.colors.text.tertiary,
    ]);
}

export type SessionHeaderAccountMenuProps = Readonly<{
    sessionId: string;
    session?: Session | null;
    /** Quiet text in the session's bar, or a labelled button on the page of a session that has ended. */
    variant?: 'header' | 'ended';
    testID?: string;
    labelTestID?: string;
}>;

export const SessionHeaderAccountMenu = React.memo(function SessionHeaderAccountMenu(
    props: SessionHeaderAccountMenuProps,
): React.ReactElement | null {
    const { theme } = useUnistyles();
    const skin = useSessionBarSkin();
    const [open, setOpen] = React.useState(false);
    const model = useSessionAccountMenuModel({
        sessionId: props.sessionId,
        session: props.session,
    });

    if (!model.available) {
        return null;
    }

    const triggerTestID = props.testID ?? 'session-header-account-menu-trigger';
    const labelTestID = props.labelTestID ?? 'session-header-account-menu-label';
    const isEnded = props.variant === 'ended';
    const dropdown = (
        <DropdownMenu
            open={open}
            onOpenChange={setOpen}
            items={model.items}
            selectedId={model.selectedId}
            onSelect={(itemId) => {
                setOpen(false);
                model.onSelectItem(itemId);
            }}
            placement="auto-vertical"
            variant="slim"
            rowKind="selectableRow"
            search={false}
            matchTriggerWidth={false}
            maxWidthCap={320}
            trigger={({ toggle }) => (
                <PressableSurface
                    onPress={toggle}
                    disabled={model.saving}
                    active={open}
                    testID={triggerTestID}
                    accessibilityLabel={t('common.labeled', { label: t('sessionInfo.sessionAccount'), value: model.pillLabel })}
                    accessibilityState={{ expanded: open, busy: model.saving }}
                    hitSlop={{ top: 8, bottom: 8 }}
                    focusRingRadius={TRIGGER_RADIUS_PX}
                    fills={isEnded ? undefined : skin?.ground?.fills}
                    style={[styles.trigger, isEnded ? styles.triggerEnded : skin?.label.box, model.saving ? styles.triggerSaving : null]}
                >
                    {isEnded ? <Icon name="key" size={13} color={theme.colors.accent.blue} /> : null}
                    <Text
                        numberOfLines={1}
                        ellipsizeMode="tail"
                        testID={labelTestID}
                        style={[styles.triggerText, isEnded ? styles.triggerTextEnded : skin?.label.text]}
                    >
                        {model.pillLabel}
                    </Text>
                    <Icon name="caret-down" size={11} color={isEnded ? theme.colors.text.secondary : skin?.label.text.color ?? theme.colors.text.tertiary} />
                </PressableSurface>
            )}
        />
    );

    if (isEnded) {
        return (
            <View style={styles.endedRow}>
                <Text style={[styles.endedLabel, { color: theme.colors.text.secondary, ...Typography.default() }]}>
                    {t('sessionInfo.sessionAccount')}
                </Text>
                {dropdown}
            </View>
        );
    }

    return dropdown;
});

export const SessionInfoAccountItem = React.memo(function SessionInfoAccountItem(props: Readonly<{
    sessionId: string;
    session: Session;
    agentIcon: React.ReactNode;
    fallbackRow: Readonly<{ title: string; detail: string }> | null;
    showDivider?: boolean;
}>): React.ReactElement {
    const [open, setOpen] = React.useState(false);
    const model = useSessionAccountMenuModel({
        sessionId: props.sessionId,
        session: props.session,
    });

    if (model.available) {
        return (
            <DropdownMenu
                open={open}
                onOpenChange={setOpen}
                items={model.items}
                selectedId={model.selectedId}
                onSelect={(itemId) => {
                    setOpen(false);
                    model.onSelectItem(itemId);
                }}
                placement="auto-vertical"
                variant="slim"
                rowKind="selectableRow"
                search={false}
                matchTriggerWidth={false}
                maxWidthCap={320}
                itemTrigger={{
                    title: props.fallbackRow?.title ?? t('sessionInfo.sessionAccount'),
                    icon: props.agentIcon,
                    showSelectedSubtitle: false,
                    detailFormatter: () => model.pillLabel,
                    itemProps: {
                        testID: 'session-info-account-trigger',
                        loading: model.saving,
                        ...(props.showDivider !== undefined ? { showDivider: props.showDivider } : {}),
                    },
                }}
            />
        );
    }

    return (
        <Item
            title={props.fallbackRow?.title ?? t('sessionInfo.sessionAccount')}
            detail={props.fallbackRow?.detail ?? t('sessionInfo.accountAuto')}
            icon={props.agentIcon}
            showChevron={false}
            showDivider={props.showDivider}
        />
    );
});

const TRIGGER_RADIUS_PX = 8;

const styles = StyleSheet.create((theme) => ({
    trigger: {
        flexShrink: 1,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        height: 28,
        maxWidth: 220,
        paddingHorizontal: 8,
        borderRadius: TRIGGER_RADIUS_PX,
    },
    triggerEnded: {
        maxWidth: 260,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.base,
    },
    triggerSaving: {
        opacity: 0.6,
    },
    triggerText: {
        flexShrink: 1,
        minWidth: 0,
        fontSize: 12,
        lineHeight: 18,
        color: theme.colors.text.secondary,
        ...Typography.default(),
    },
    triggerTextEnded: {
        color: theme.colors.text.primary,
        ...Typography.default('semiBold'),
    },
    endedRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        flexWrap: 'wrap',
    },
    endedLabel: {
        fontSize: 13,
    },
}));
