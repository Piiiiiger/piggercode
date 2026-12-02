import * as React from 'react';
import { Pressable, View, useWindowDimensions } from 'react-native';
import { useRouter } from 'expo-router';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import {
    buildConnectedServiceProfileOptionsByServiceId,
    isConnectedServiceProfileOptionSelectable,
    resolveAgentIdFromSessionMetadata,
    type ConnectedServicesProfileOption,
} from '@piggercode/agents';
import type { ConnectedServiceId } from '@piggercode/protocol';

import { getAgentCore, resolveAgentIdFromFlavor } from '@/agents/catalog/catalog';
import { ConnectedServiceQuotaBadgesView } from '@/components/settings/connectedServices/ConnectedServiceQuotaBadgesView';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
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
import {
    connectedServiceProfileKey,
    resolveConnectedServiceProfilePriority,
} from '@/sync/domains/connectedServices/connectedServiceProfilePreferences';
import {
    formatConnectedProfileOptionLabel,
    readActiveTerminalConnectedSelection,
    readTerminalAccountAssignment,
    resolvePrimaryServiceIdForTerminalAgent,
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
import { fireAndForget } from '@/utils/system/fireAndForget';

const EMPTY_ITEMS: readonly DropdownMenuItem[] = [];
const EMPTY_TERMINAL_PROFILES: ReadonlyArray<{ serviceId: ConnectedServiceId; option: ConnectedServicesProfileOption }> = [];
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

    const terminalServices = React.useMemo<readonly ConnectedServiceId[]>(() => {
        if (!enabled) return [];
        if (resolvedAgentId === 'codex') return ['openai-codex', 'openai'];
        if (resolvedAgentId === 'claude') return ['claude-subscription', 'anthropic'];
        return [];
    }, [enabled, resolvedAgentId]);

    const selectableTerminalProfiles = React.useMemo(() => {
        if (!enabled || !isTerminalConnectedAgent || !resolvedAgentId) return EMPTY_TERMINAL_PROFILES;
        const byService = buildConnectedServiceProfileOptionsByServiceId({
            accountProfileConnectedServicesV2: accountProfile?.connectedServicesV2 ?? [],
            agentCore: getAgentCore(resolvedAgentId),
            supportedConnectedServiceIds: terminalServices,
            labelsByKey: connectedServicesProfileLabelByKey ?? {},
        });
        const list: Array<{ serviceId: ConnectedServiceId; option: ConnectedServicesProfileOption }> = [];
        for (const serviceId of terminalServices) {
            const serviceOptions = (byService[serviceId] ?? []).filter(isConnectedServiceProfileOptionSelectable);
            serviceOptions.sort((a, b) => (
                resolveConnectedServiceProfilePriority({
                    prioritiesByKey: connectedServicesProfilePriorityByKey,
                    serviceId,
                    profileId: b.profileId,
                }) - resolveConnectedServiceProfilePriority({
                    prioritiesByKey: connectedServicesProfilePriorityByKey,
                    serviceId,
                    profileId: a.profileId,
                })
            ));
            for (const option of serviceOptions) {
                list.push({ serviceId, option });
            }
        }
        return list;
    }, [
        accountProfile?.connectedServicesV2,
        connectedServicesProfileLabelByKey,
        connectedServicesProfilePriorityByKey,
        enabled,
        isTerminalConnectedAgent,
        resolvedAgentId,
        terminalServices,
    ]);

    const quotaRequestProfiles = React.useMemo(
        () => (selectableTerminalProfiles.length === 0
            ? EMPTY_QUOTA_REQUEST_PROFILES
            : selectableTerminalProfiles.map(({ serviceId, option }) => ({
                serviceId,
                profileId: option.profileId,
                credentialHealthStatus: option.status,
            }))),
        [selectableTerminalProfiles],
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
                params: { serviceId: resolvePrimaryServiceIdForTerminalAgent(agent) },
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
                | { v: 1; mode: 'native'; assignedAtMs: number }
                | { v: 1; mode: 'profile'; serviceId: ConnectedServiceId; profileId: string; assignedAtMs: number };

            if (itemId === 'terminal:auto') {
                nextAssignment = { v: 1, mode: 'auto', assignedAtMs: Date.now() };
            } else if (itemId === 'terminal:native') {
                nextAssignment = { v: 1, mode: 'native', assignedAtMs: Date.now() };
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
                    pct ? `${pct} remaining` : null,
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
            const primaryServiceId = resolvePrimaryServiceIdForTerminalAgent(agent);
            const isApiKeyProfileSelection = activeTerminalSelection?.kind === 'profile'
                && activeTerminalSelection.serviceId !== primaryServiceId;
            const selectedMode = terminalAssignment
                ? terminalAssignment.mode
                : activeTerminalSelection?.kind === 'native'
                    ? 'native'
                    : isApiKeyProfileSelection
                        ? 'profile'
                        : activeTerminalSelection?.kind === 'profile' || selectableTerminalProfiles.length > 0
                            ? 'auto'
                            : 'native';

            if (liveSession.active) {
                if (activeTerminalSelection?.kind === 'profile') {
                    const profileLabel = labelForTerminalProfile(activeTerminalSelection.serviceId, activeTerminalSelection.profileId);
                    pillLabel = (terminalAssignment?.mode === 'profile' || isApiKeyProfileSelection)
                        ? profileLabel
                        : t('sessionInfo.sessionAccountAutoPrefix', { account: profileLabel });
                } else {
                    pillLabel = t('sessionInfo.accountNative');
                }
            } else if (terminalAssignment?.mode === 'profile') {
                pillLabel = labelForTerminalProfile(terminalAssignment.serviceId, terminalAssignment.profileId);
            } else if (terminalAssignment?.mode === 'native') {
                pillLabel = t('sessionInfo.accountNative');
            } else if (terminalAssignment?.mode === 'auto') {
                pillLabel = t('sessionInfo.accountAuto');
            } else if (activeTerminalSelection?.kind === 'profile') {
                const profileLabel = labelForTerminalProfile(activeTerminalSelection.serviceId, activeTerminalSelection.profileId);
                pillLabel = isApiKeyProfileSelection
                    ? profileLabel
                    : t('sessionInfo.sessionAccountAutoPrefix', { account: profileLabel });
            } else if (selectableTerminalProfiles.length > 0 && !activeTerminalSelection) {
                pillLabel = t('sessionInfo.accountAuto');
            } else {
                pillLabel = t('sessionInfo.accountNative');
            }

            selectedId = terminalAssignment?.mode === 'profile'
                ? `terminal:profile:${terminalAssignment.serviceId}:${terminalAssignment.profileId}`
                : selectedMode === 'native'
                    ? 'terminal:native'
                    : 'terminal:auto';

            if (selectableTerminalProfiles.length > 0) {
                items.push({
                    id: 'terminal:auto',
                    testID: 'session-header-account-item:auto',
                    title: t('sessionInfo.accountAuto'),
                    subtitle: t('sessionInfo.accountAutoSubtitle'),
                    icon: (
                        <Icon
                            name={selectedMode === 'auto' ? 'check-circle' : 'circle'}
                            size={ICON_SIZE.sm}
                            color={theme.colors.accent.blue}
                        />
                    ),
                });
            }

            const terminalTitleCounts = new Map<string, number>();
            for (const { option } of selectableTerminalProfiles) {
                const title = formatConnectedProfileOptionLabel(option);
                terminalTitleCounts.set(title, (terminalTitleCounts.get(title) ?? 0) + 1);
            }

            for (const { serviceId, option } of selectableTerminalProfiles) {
                const isSelected = terminalAssignment?.mode === 'profile'
                    && terminalAssignment.serviceId === serviceId
                    && terminalAssignment.profileId === option.profileId;
                const title = formatConnectedProfileOptionLabel(option);
                const badges = quotaBadgesByKey[connectedServiceProfileKey({ serviceId, profileId: option.profileId })] ?? [];
                const prio = resolveConnectedServiceProfilePriority({
                    prioritiesByKey: connectedServicesProfilePriorityByKey,
                    serviceId,
                    profileId: option.profileId,
                });
                const prioBadge = prio !== 0 ? t('connectedServices.overview.priorityBadge', { priority: String(prio) }) : null;
                const email = (option.providerEmail ?? '').trim();
                const disambiguator = (terminalTitleCounts.get(title) ?? 0) > 1 && email && email !== title ? email : null;
                const subtitleParts = [disambiguator, prioBadge].filter(Boolean);
                items.push({
                    id: `terminal:profile:${serviceId}:${option.profileId}`,
                    testID: `session-header-account-item:${serviceId}:${option.profileId}`,
                    title,
                    subtitle: subtitleParts.length > 0 ? subtitleParts.join(' · ') : undefined,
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
                id: 'terminal:native',
                testID: 'session-header-account-item:native',
                title: t('sessionInfo.accountNative'),
                subtitle: t('sessionInfo.accountNativeSubtitle'),
                icon: (
                    <Icon
                        name={selectedMode === 'native' ? 'check-circle' : 'circle'}
                        size={ICON_SIZE.sm}
                        color={theme.colors.accent.blue}
                    />
                ),
            });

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
        connectedServicesProfilePriorityByKey,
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
        selectableTerminalProfiles,
        terminalAssignment,
        theme.colors.accent.blue,
        theme.colors.text.tertiary,
    ]);
}

export type SessionHeaderAccountMenuProps = Readonly<{
    sessionId: string;
    session?: Session | null;
    variant?: 'header' | 'toolbar' | 'ended';
    testID?: string;
    labelTestID?: string;
}>;

export const SessionHeaderAccountMenu = React.memo(function SessionHeaderAccountMenu(
    props: SessionHeaderAccountMenuProps,
): React.ReactElement | null {
    const { theme } = useUnistyles();
    const { width: windowWidth } = useWindowDimensions();
    const [open, setOpen] = React.useState(false);
    const variant = props.variant ?? 'header';
    const model = useSessionAccountMenuModel({
        sessionId: props.sessionId,
        session: props.session,
    });

    if (!model.available) {
        return null;
    }

    const triggerTestID = props.testID ?? 'session-header-account-menu-trigger';
    const labelTestID = props.labelTestID ?? 'session-header-account-menu-label';
    const isToolbar = variant === 'toolbar';
    const isEnded = variant === 'ended';
    const compactToolbar = isToolbar && windowWidth > 0 && windowWidth < 520;
    const pillMaxWidth = isToolbar
        ? (compactToolbar ? 124 : 220)
        : isEnded
            ? 260
            : 168;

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
                <Pressable
                    onPress={toggle}
                    disabled={model.saving}
                    testID={triggerTestID}
                    accessibilityRole="button"
                    accessibilityLabel={`${t('sessionInfo.sessionAccount')}: ${model.pillLabel}`}
                    style={({ pressed }) => [
                        isToolbar || isEnded ? styles.toolbarPill : styles.headerPill,
                        {
                            maxWidth: pillMaxWidth,
                            backgroundColor: isToolbar || isEnded
                                ? theme.colors.surface.base
                                : theme.colors.state.neutral.background,
                            borderColor: theme.colors.border.default,
                            opacity: model.saving ? 0.6 : pressed ? 0.75 : 1,
                        },
                    ]}
                >
                    <View style={styles.pillInner}>
                        <Icon
                            name="key"
                            size={isToolbar || isEnded ? 13 : 11}
                            color={theme.colors.accent.blue}
                        />
                        <Text
                            numberOfLines={1}
                            ellipsizeMode="tail"
                            testID={labelTestID}
                            style={[
                                isToolbar || isEnded ? styles.toolbarPillText : styles.headerPillText,
                                {
                                    color: isToolbar || isEnded
                                        ? theme.colors.text.primary
                                        : theme.colors.state.neutral.foreground,
                                    ...Typography.default('semiBold'),
                                },
                            ]}
                        >
                            {model.pillLabel}
                        </Text>
                        <Icon
                            name="caret-down"
                            size={isToolbar || isEnded ? 12 : 11}
                            color={isToolbar || isEnded
                                ? theme.colors.text.secondary
                                : theme.colors.state.neutral.foreground}
                        />
                    </View>
                </Pressable>
            )}
        />
    );

    if (isEnded) {
        return (
            <View style={styles.endedRow}>
                <Text style={[styles.endedLabel, { color: theme.colors.text.secondary, ...Typography.default() }]}>
                    {`${t('sessionInfo.sessionAccount')}:`}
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

const styles = StyleSheet.create(() => ({
    headerPill: {
        borderRadius: 8,
        borderWidth: 1,
        paddingHorizontal: 8,
        paddingVertical: 2,
        flexShrink: 1,
    },
    toolbarPill: {
        borderRadius: 8,
        borderWidth: 1,
        paddingHorizontal: 9,
        paddingVertical: 4,
        flexShrink: 1,
    },
    pillInner: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        minWidth: 0,
    },
    headerPillText: {
        fontSize: 11,
        lineHeight: 14,
        flexShrink: 1,
        minWidth: 0,
    },
    toolbarPillText: {
        fontSize: 12,
        lineHeight: 16,
        flexShrink: 1,
        minWidth: 0,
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
