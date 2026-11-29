import * as React from 'react';
import { Pressable, View } from 'react-native';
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
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useConnectedServiceQuotaBadges } from '@/hooks/server/connectedServices/useConnectedServiceQuotaBadges';
import {
    formatAgyAccountWithSlot,
    formatAgyLowestRemainingPercent,
    useMachineAgyAccounts,
} from '@/hooks/server/connectedServices/useMachineAgyAccounts';
import { Modal } from '@/modal';
import { agyAccountLabel } from '@/sync/domains/connectedServices/agyAccountLabel';
import {
    readAgyAccountAssignment,
    readAgyAccountId,
} from '@/sync/domains/connectedServices/agyAccountSwitch';
import { connectedServiceProfileKey } from '@/sync/domains/connectedServices/connectedServiceProfilePreferences';
import {
    formatConnectedProfileOptionLabel,
    readActiveTerminalConnectedSelection,
    readTerminalAccountAssignment,
    resolvePrimaryServiceIdForTerminalAgent,
    resolveTerminalConnectedProfileLabel,
} from '@/sync/domains/connectedServices/terminalAccountSwitch';
import { getSessionStorageKind } from '@/sync/domains/session/sessionStorageKind';
import { useSession, useSetting } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { assignAgySessionAccount, type SessionAccountAssignResult } from '@/sync/ops/agyAccountSwitch';
import { readDisplayMachineTargetForSession } from '@/sync/ops/sessionMachineTarget';
import { assignTerminalSessionAccount } from '@/sync/ops/terminalAccountSwitch';
import { useProfile } from '@/sync/store/hooks';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

export type SessionHeaderAccountMenuProps = Readonly<{
    sessionId: string;
    session: Session;
}>;

export const SessionHeaderAccountMenu = React.memo(function SessionHeaderAccountMenu(
    props: SessionHeaderAccountMenuProps,
): React.ReactElement | null {
    const { theme } = useUnistyles();
    const router = useRouter();
    const liveSession = useSession(props.sessionId) ?? props.session;
    const [open, setOpen] = React.useState(false);
    const [saving, setSaving] = React.useState(false);

    const canMutateSession = !liveSession.accessLevel
        || liveSession.accessLevel === 'edit'
        || liveSession.accessLevel === 'admin';
    const isDirectLinkedSession = getSessionStorageKind(liveSession) === 'direct';
    const isLegacyRunningChatSession = liveSession.active === true && liveSession.metadata?.nativeTerminal !== true;

    const resolvedAgentId = resolveAgentIdFromSessionMetadata(liveSession.metadata)
        ?? resolveAgentIdFromFlavor(liveSession.metadata?.flavor ?? null);
    const isAgy = resolvedAgentId === 'agy';
    const isTerminalConnectedAgent = resolvedAgentId === 'codex' || resolvedAgentId === 'claude';

    const machineId = React.useMemo(() => {
        const displayMachineId = readDisplayMachineTargetForSession({
            sessionId: props.sessionId,
            metadata: liveSession.metadata,
        })?.machineId;
        if (typeof displayMachineId === 'string' && displayMachineId.trim()) {
            return displayMachineId.trim();
        }
        const rawMetaMachineId = liveSession.metadata?.machineId;
        return typeof rawMetaMachineId === 'string' && rawMetaMachineId.trim()
            ? rawMetaMachineId.trim()
            : null;
    }, [liveSession.metadata, props.sessionId]);

    const agyAccounts = useMachineAgyAccounts(machineId, canMutateSession && !isDirectLinkedSession && isAgy);
    const accountProfile = useProfile();
    const connectedServicesProfileLabelByKey = useSetting('connectedServicesProfileLabelByKey');

    const terminalServices = React.useMemo<readonly ConnectedServiceId[]>(() => {
        if (resolvedAgentId === 'codex') return ['openai-codex', 'openai'];
        if (resolvedAgentId === 'claude') return ['claude-subscription', 'anthropic'];
        return [];
    }, [resolvedAgentId]);

    const selectableTerminalProfiles = React.useMemo(() => {
        if (!isTerminalConnectedAgent) return [];
        const byService = buildConnectedServiceProfileOptionsByServiceId({
            accountProfileConnectedServicesV2: accountProfile?.connectedServicesV2 ?? [],
            agentCore: getAgentCore(resolvedAgentId),
            supportedConnectedServiceIds: terminalServices,
            labelsByKey: connectedServicesProfileLabelByKey ?? {},
        });
        const list: Array<{ serviceId: ConnectedServiceId; option: ConnectedServicesProfileOption }> = [];
        for (const serviceId of terminalServices) {
            for (const option of byService[serviceId] ?? []) {
                if (isConnectedServiceProfileOptionSelectable(option)) {
                    list.push({ serviceId, option });
                }
            }
        }
        return list;
    }, [accountProfile?.connectedServicesV2, connectedServicesProfileLabelByKey, isTerminalConnectedAgent, terminalServices]);

    const quotaRequestProfiles = React.useMemo(
        () => selectableTerminalProfiles.map(({ serviceId, option }) => ({
            serviceId,
            profileId: option.profileId,
            credentialHealthStatus: option.status,
        })),
        [selectableTerminalProfiles],
    );
    const quotaBadgesByKey = useConnectedServiceQuotaBadges(quotaRequestProfiles);

    const activeAgyAccountId = React.useMemo(() => readAgyAccountId(liveSession.metadata), [liveSession.metadata]);
    const agyAssignment = React.useMemo(() => readAgyAccountAssignment(liveSession.metadata), [liveSession.metadata]);

    const terminalAssignment = React.useMemo(
        () => readTerminalAccountAssignment(liveSession.metadata),
        [liveSession.metadata],
    );
    const activeTerminalSelection = React.useMemo(
        () => (isTerminalConnectedAgent
            ? readActiveTerminalConnectedSelection(liveSession.metadata, resolvedAgentId)
            : null),
        [isTerminalConnectedAgent, liveSession.metadata, resolvedAgentId],
    );

    const labelForAgyId = React.useCallback((id: string): string => {
        const match = agyAccounts.find((account) => account.accountId === id);
        return match ? formatAgyAccountWithSlot(match) : agyAccountLabel({ accountId: id });
    }, [agyAccounts]);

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

    if (!canMutateSession || isDirectLinkedSession || isLegacyRunningChatSession || (!isAgy && !isTerminalConnectedAgent)) {
        return null;
    }

    if (isAgy && agyAccounts.length === 0 && !activeAgyAccountId && !agyAssignment) {
        return null;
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

        for (const account of agyAccounts) {
            const isSelected = agyAssignment?.mode === 'account' && agyAssignment.accountId === account.accountId;
            const pct = formatAgyLowestRemainingPercent(account);
            items.push({
                id: `agy:${account.accountId}`,
                testID: `session-header-account-item:${account.accountId}`,
                title: formatAgyAccountWithSlot(account),
                subtitle: pct ? `${pct} remaining` : undefined,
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
                    title: agyAccountLabel({ accountId: fallbackId }),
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
        const agent = resolvedAgentId;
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

        for (const { serviceId, option } of selectableTerminalProfiles) {
            const isSelected = terminalAssignment?.mode === 'profile'
                && terminalAssignment.serviceId === serviceId
                && terminalAssignment.profileId === option.profileId;
            const badges = quotaBadgesByKey[connectedServiceProfileKey({ serviceId, profileId: option.profileId })] ?? [];
            items.push({
                id: `terminal:profile:${serviceId}:${option.profileId}`,
                testID: `session-header-account-item:${serviceId}:${option.profileId}`,
                title: formatConnectedProfileOptionLabel(option),
                subtitle: option.profileId,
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

    const onSelectItem = (itemId: string) => {
        setOpen(false);
        if (itemId === 'agy:manage') {
            router.push('/settings/connected-services');
            return;
        }
        if (itemId.startsWith('terminal:manage:')) {
            const agent = itemId.slice('terminal:manage:'.length) as 'codex' | 'claude';
            router.push({
                pathname: '/settings/connected-services/[serviceId]',
                params: { serviceId: resolvePrimaryServiceIdForTerminalAgent(agent) },
            } as any);
            return;
        }

        if (isAgy) {
            const nextAssignment = itemId === 'agy:auto'
                ? ({ v: 1, mode: 'auto', assignedAtMs: Date.now() } as const)
                : ({ v: 1, mode: 'account', accountId: itemId.slice('agy:'.length), assignedAtMs: Date.now() } as const);
            setSaving(true);
            fireAndForget((async () => {
                try {
                    const result = await assignAgySessionAccount({
                        sessionId: props.sessionId,
                        active: liveSession.active === true,
                        assignment: nextAssignment,
                    });
                    handleAssignResult(result);
                } finally {
                    setSaving(false);
                }
            })(), { tag: 'SessionHeaderAccountMenu.assignAgy' });
            return;
        }

        if (isTerminalConnectedAgent) {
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
                if (sep <= 0) return;
                const serviceId = rest.slice(0, sep) as ConnectedServiceId;
                const profileId = rest.slice(sep + 1);
                nextAssignment = { v: 1, mode: 'profile', serviceId, profileId, assignedAtMs: Date.now() };
            } else {
                return;
            }

            setSaving(true);
            fireAndForget((async () => {
                try {
                    const result = await assignTerminalSessionAccount({
                        sessionId: props.sessionId,
                        active: liveSession.active === true,
                        agentId: resolvedAgentId,
                        assignment: nextAssignment,
                    });
                    handleAssignResult(result);
                } finally {
                    setSaving(false);
                }
            })(), { tag: 'SessionHeaderAccountMenu.assignTerminal' });
        }
    };

    return (
        <DropdownMenu
            open={open}
            onOpenChange={setOpen}
            items={items}
            selectedId={selectedId}
            onSelect={onSelectItem}
            placement="bottom"
            variant="slim"
            rowKind="selectableRow"
            search={false}
            matchTriggerWidth={false}
            maxWidthCap={320}
            trigger={({ toggle }) => (
                <Pressable
                    onPress={toggle}
                    disabled={saving}
                    testID="session-header-account-menu-trigger"
                    accessibilityRole="button"
                    accessibilityLabel={`${t('sessionInfo.sessionAccount')}: ${pillLabel}`}
                    style={({ pressed }) => [
                        styles.pill,
                        {
                            backgroundColor: theme.colors.state.neutral.background,
                            opacity: saving ? 0.6 : pressed ? 0.75 : 1,
                        },
                    ]}
                >
                    <View style={styles.pillInner}>
                        <Text
                            numberOfLines={1}
                            ellipsizeMode="tail"
                            testID="session-header-account-menu-label"
                            style={[
                                styles.pillText,
                                {
                                    color: theme.colors.state.neutral.foreground,
                                    ...Typography.default('semiBold'),
                                },
                            ]}
                        >
                            {pillLabel}
                        </Text>
                        <Icon
                            name="caret-down"
                            size={12}
                            color={theme.colors.state.neutral.foreground}
                        />
                    </View>
                </Pressable>
            )}
        />
    );
});

const styles = StyleSheet.create(() => ({
    pill: {
        borderRadius: 8,
        paddingHorizontal: 8,
        paddingVertical: 2,
        maxWidth: 190,
        flexShrink: 1,
    },
    pillInner: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
    },
    pillText: {
        fontSize: 10,
        lineHeight: 14,
        flexShrink: 1,
    },
}));
