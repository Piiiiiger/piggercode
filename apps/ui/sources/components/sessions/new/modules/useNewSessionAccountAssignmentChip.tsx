import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import {
    AgyAccountAssignmentV1Schema,
    TerminalAccountAssignmentV1Schema,
    type AgyAccountAssignmentV1,
    type ConnectedServiceBindingsV1,
    type ConnectedServiceId,
    type TerminalAccountAssignmentV1,
} from '@piggercode/protocol';

import { getAgentCore } from '@/agents/catalog/catalog';
import type { AgentInputExtraActionChip } from '@/components/sessions/agentInput/agentInputContracts';
import type { AgentInputContentPopoverRenderArgs } from '@/components/sessions/agentInput/components/AgentInputContentPopover';
import { createConnectedServicesAuthActionChip } from '@/components/sessions/agentInput/definitions/createConnectedServicesAuthActionChip';
import { deferAgentInputPopoverClose } from '@/components/sessions/agentInput/selection/deferAgentInputPopoverClose';
import {
    buildConnectedServiceProfileOptionsByServiceId,
    isConnectedServiceProfileOptionSelectable,
    type ConnectedServicesProfileOption,
} from '@/components/sessions/new/modules/connectedServicesNewSessionBindings';
import { ConnectedServiceQuotaBadgesView } from '@/components/settings/connectedServices/ConnectedServiceQuotaBadgesView';
import { Icon } from '@/components/ui/icons/Icon';
import { normalizeNodeForView } from '@/components/ui/rendering/normalizeNodeForView';
import {
    SelectionList,
    resolvePopoverSelectionListHeightBehavior,
    type SelectionListOption,
} from '@/components/ui/selectionList';
import { useConnectedServiceQuotaBadges } from '@/hooks/server/connectedServices/useConnectedServiceQuotaBadges';
import {
    formatAgyLowestRemainingPercent,
    useMachineAgyAccounts,
} from '@/hooks/server/connectedServices/useMachineAgyAccounts';
import {
    agyAccountLabel,
    resolveAgyAccountRemark,
} from '@/sync/domains/connectedServices/agyAccountLabel';
import {
    connectedServiceProfileKey,
    resolveConnectedServiceProfilePriority,
} from '@/sync/domains/connectedServices/connectedServiceProfilePreferences';
import {
    formatConnectedProfileOptionLabel,
    resolvePrimaryServiceIdForTerminalAgent,
} from '@/sync/domains/connectedServices/terminalAccountSwitch';
import { useProfile } from '@/sync/store/hooks';
import { t } from '@/text';

export const NEW_SESSION_AGY_ASSIGNMENT_OPTION_KEY = 'agyAccountAssignmentV1' as const;
export const NEW_SESSION_TERMINAL_ASSIGNMENT_OPTION_KEY = 'terminalAccountAssignmentV1' as const;

export function useNewSessionAccountAssignmentChip(params: Readonly<{
    agentId: string;
    targetMachineId: string | null;
    connectedServicesFeatureEnabled?: boolean;
    defaultBindingsPayload?: ConnectedServiceBindingsV1 | null;
    agentOptionState: Record<string, unknown> | null;
    settings: {
        connectedServicesProfileLabelByKey: Record<string, string | undefined>;
        connectedServicesProfilePriorityByKey?: Record<string, number | undefined>;
    };
    router: {
        push: (path: string | { pathname: string; params?: Record<string, string> }) => void;
    };
    setAgentOptionStateForCurrentAgent: (key: string, value: unknown) => void;
}>): Readonly<{
    accountAssignmentChip: AgentInputExtraActionChip | null;
    agyAccountAssignmentV1: AgyAccountAssignmentV1 | null;
    terminalAccountAssignmentV1: TerminalAccountAssignmentV1 | null;
    terminalConnectedServicesPayload: ConnectedServiceBindingsV1 | null;
}> {
    const { theme } = useUnistyles();
    const accountProfile = useProfile();
    const connectedServicesFeatureEnabled = params.connectedServicesFeatureEnabled !== false;
    const normalizedAgentId = params.agentId.trim();
    const isAgy = normalizedAgentId === 'agy';
    const isTerminalConnectedAgent = normalizedAgentId === 'codex' || normalizedAgentId === 'claude';

    const agyAccounts = useMachineAgyAccounts(params.targetMachineId, isAgy);
    const orderedAgyAccounts = React.useMemo(
        () => [...agyAccounts].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0)),
        [agyAccounts],
    );

    const terminalServices = React.useMemo<readonly ConnectedServiceId[]>(() => {
        if (!connectedServicesFeatureEnabled) return [];
        if (normalizedAgentId === 'codex') return ['openai-codex', 'openai'];
        if (normalizedAgentId === 'claude') return ['claude-subscription', 'anthropic'];
        return [];
    }, [connectedServicesFeatureEnabled, normalizedAgentId]);

    const profileOptionsByServiceId = React.useMemo(() => {
        if (!isTerminalConnectedAgent) return {};
        return buildConnectedServiceProfileOptionsByServiceId({
            accountProfileConnectedServicesV2: accountProfile?.connectedServicesV2 ?? [],
            agentCore: getAgentCore(normalizedAgentId as 'codex' | 'claude'),
            supportedConnectedServiceIds: terminalServices,
            labelsByKey: params.settings.connectedServicesProfileLabelByKey ?? {},
        });
    }, [accountProfile?.connectedServicesV2, isTerminalConnectedAgent, normalizedAgentId, params.settings.connectedServicesProfileLabelByKey, terminalServices]);

    const selectableTerminalProfiles = React.useMemo(() => {
        const list: Array<{ serviceId: ConnectedServiceId; option: ConnectedServicesProfileOption }> = [];
        for (const serviceId of terminalServices) {
            const serviceOptions = (profileOptionsByServiceId[serviceId] ?? []).filter(isConnectedServiceProfileOptionSelectable);
            serviceOptions.sort((a, b) => (
                resolveConnectedServiceProfilePriority({
                    prioritiesByKey: params.settings.connectedServicesProfilePriorityByKey,
                    serviceId,
                    profileId: b.profileId,
                }) - resolveConnectedServiceProfilePriority({
                    prioritiesByKey: params.settings.connectedServicesProfilePriorityByKey,
                    serviceId,
                    profileId: a.profileId,
                })
            ));
            for (const option of serviceOptions) {
                list.push({ serviceId, option });
            }
        }
        return list;
    }, [params.settings.connectedServicesProfilePriorityByKey, profileOptionsByServiceId, terminalServices]);

    const quotaRequestProfiles = React.useMemo(
        () => selectableTerminalProfiles.map(({ serviceId, option }) => ({
            serviceId,
            profileId: option.profileId,
            credentialHealthStatus: option.status,
        })),
        [selectableTerminalProfiles],
    );
    const quotaBadgesByKey = useConnectedServiceQuotaBadges(quotaRequestProfiles);

    const storedAgyAssign = React.useMemo(() => {
        if (!isAgy) return null;
        const parsed = AgyAccountAssignmentV1Schema.safeParse(params.agentOptionState?.[NEW_SESSION_AGY_ASSIGNMENT_OPTION_KEY]);
        return parsed.success ? parsed.data : null;
    }, [isAgy, params.agentOptionState]);

    const storedTerminalAssign = React.useMemo(() => {
        if (!isTerminalConnectedAgent) return null;
        const parsed = TerminalAccountAssignmentV1Schema.safeParse(params.agentOptionState?.[NEW_SESSION_TERMINAL_ASSIGNMENT_OPTION_KEY]);
        return parsed.success ? parsed.data : null;
    }, [isTerminalConnectedAgent, params.agentOptionState]);

    const effectiveAgyAssignment = React.useMemo<AgyAccountAssignmentV1 | null>(() => {
        if (!isAgy) return null;
        if (storedAgyAssign?.mode === 'account') {
            if (agyAccounts.length === 0 || agyAccounts.some((a) => a.accountId === storedAgyAssign.accountId)) {
                return storedAgyAssign;
            }
        }
        return storedAgyAssign?.mode === 'auto' ? storedAgyAssign : null;
    }, [agyAccounts, isAgy, storedAgyAssign]);

    const effectiveTerminalAssignment = React.useMemo<TerminalAccountAssignmentV1 | null>(() => {
        if (!isTerminalConnectedAgent) return null;
        if (storedTerminalAssign?.mode === 'profile') {
            const exists = selectableTerminalProfiles.some(
                (p) => p.serviceId === storedTerminalAssign.serviceId && p.option.profileId === storedTerminalAssign.profileId,
            );
            if (exists) return storedTerminalAssign;
        }
        if (storedTerminalAssign?.mode === 'native' || storedTerminalAssign?.mode === 'auto') {
            return storedTerminalAssign;
        }
        return null;
    }, [isTerminalConnectedAgent, selectableTerminalProfiles, storedTerminalAssign]);

    const terminalConnectedServicesPayload = React.useMemo<ConnectedServiceBindingsV1 | null>(() => {
        if (!isTerminalConnectedAgent || !effectiveTerminalAssignment) return null;
        const primary = resolvePrimaryServiceIdForTerminalAgent(normalizedAgentId as 'codex' | 'claude');
        if (effectiveTerminalAssignment.mode === 'native') {
            return { v: 1, bindingsByServiceId: { [primary]: { source: 'native' } } };
        }
        if (effectiveTerminalAssignment.mode === 'profile') {
            return {
                v: 1,
                bindingsByServiceId: {
                    [effectiveTerminalAssignment.serviceId]: {
                        source: 'connected',
                        selection: 'profile',
                        profileId: effectiveTerminalAssignment.profileId,
                    },
                },
            };
        }
        return null;
    }, [effectiveTerminalAssignment, isTerminalConnectedAgent, normalizedAgentId]);

    const renderCheckIcon = React.useCallback((selected: boolean) => (
        normalizeNodeForView(
            <Icon
                name={selected ? 'check-circle' : 'circle'}
                size={20}
                color={theme.colors.accent.blue}
            />,
        )
    ), [theme.colors.accent.blue]);

    const renderSettingsIcon = React.useCallback(() => (
        normalizeNodeForView(<Icon name="sliders-horizontal" size={20} color={theme.colors.text.tertiary} />)
    ), [theme.colors.text.tertiary]);

    const resolvedTerminalDisplay = React.useMemo((): Readonly<{
        mode: 'auto' | 'native' | 'profile';
        selectedProfile: { serviceId: ConnectedServiceId; option: ConnectedServicesProfileOption } | null;
    }> => {
        if (effectiveTerminalAssignment) {
            if (effectiveTerminalAssignment.mode === 'profile') {
                const match = selectableTerminalProfiles.find(
                    (p) => p.serviceId === effectiveTerminalAssignment.serviceId && p.option.profileId === effectiveTerminalAssignment.profileId,
                ) ?? null;
                return { mode: 'profile', selectedProfile: match };
            }
            return { mode: effectiveTerminalAssignment.mode, selectedProfile: null };
        }
        const defaultByService = params.defaultBindingsPayload?.bindingsByServiceId;
        if (defaultByService) {
            for (const serviceId of terminalServices) {
                const entry = defaultByService[serviceId];
                if (entry?.source === 'connected' && entry.selection === 'profile' && typeof entry.profileId === 'string') {
                    const match = selectableTerminalProfiles.find(
                        (p) => p.serviceId === serviceId && p.option.profileId === entry.profileId,
                    ) ?? null;
                    if (match) return { mode: 'profile', selectedProfile: match };
                }
            }
            const relevantEntries = terminalServices
                .map((serviceId) => defaultByService[serviceId])
                .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
            if (relevantEntries.length > 0 && relevantEntries.every((entry) => entry.source === 'native')) {
                return { mode: 'native', selectedProfile: null };
            }
        }
        return {
            mode: selectableTerminalProfiles.length > 0 ? 'auto' : 'native',
            selectedProfile: null,
        };
    }, [effectiveTerminalAssignment, params.defaultBindingsPayload, selectableTerminalProfiles, terminalServices]);

    const formatAgyAccountTitle = React.useCallback((account: Readonly<{
        accountId: string;
        accountEntry?: string;
        email?: string | null;
    }>): string => {
        const remark = resolveAgyAccountRemark({
            labelsByKey: params.settings.connectedServicesProfileLabelByKey,
            machineId: params.targetMachineId,
            accountId: account.accountId,
            accountEntry: account.accountEntry,
        });
        return agyAccountLabel({
            accountId: account.accountId,
            email: account.email,
            label: remark,
        });
    }, [params.settings.connectedServicesProfileLabelByKey, params.targetMachineId]);

    const chipData = React.useMemo(() => {
        if (isAgy) {
            if (agyAccounts.length === 0) return null;
            const selectedAccount = effectiveAgyAssignment?.mode === 'account'
                ? agyAccounts.find((a) => a.accountId === effectiveAgyAssignment.accountId) ?? null
                : null;
            const label = selectedAccount
                ? formatAgyAccountTitle(selectedAccount)
                : t('sessionInfo.accountAuto');
            const stabilityKey = JSON.stringify({
                agent: 'agy',
                sel: effectiveAgyAssignment?.mode === 'account' ? effectiveAgyAssignment.accountId : 'auto',
                accounts: orderedAgyAccounts.map((a) => [
                    a.accountId,
                    a.email,
                    formatAgyAccountTitle(a),
                    a.priority ?? 0,
                    formatAgyLowestRemainingPercent(a),
                ]),
            });
            return {
                label,
                authSource: 'connected' as const,
                count: agyAccounts.length,
                stabilityKey,
            };
        }

        if (isTerminalConnectedAgent) {
            const { mode, selectedProfile } = resolvedTerminalDisplay;
            const label = mode === 'native'
                ? t('sessionInfo.accountNative')
                : selectedProfile
                    ? formatConnectedProfileOptionLabel(selectedProfile.option)
                    : t('sessionInfo.accountAuto');
            const stabilityKey = JSON.stringify({
                agent: normalizedAgentId,
                mode,
                profile: selectedProfile ? `${selectedProfile.serviceId}:${selectedProfile.option.profileId}` : null,
                options: selectableTerminalProfiles.map(({ serviceId, option }) => [
                    serviceId,
                    option.profileId,
                    option.label,
                    option.providerEmail,
                    resolveConnectedServiceProfilePriority({
                        prioritiesByKey: params.settings.connectedServicesProfilePriorityByKey,
                        serviceId,
                        profileId: option.profileId,
                    }),
                    quotaBadgesByKey[connectedServiceProfileKey({ serviceId, profileId: option.profileId })]?.map((b) => b.text) ?? [],
                ]),
            });
            return {
                label,
                authSource: mode === 'native' ? ('native' as const) : ('connected' as const),
                count: selectableTerminalProfiles.length,
                stabilityKey,
            };
        }

        return null;
    }, [
        agyAccounts.length,
        agyAccounts,
        effectiveAgyAssignment,
        formatAgyAccountTitle,
        isAgy,
        isTerminalConnectedAgent,
        normalizedAgentId,
        orderedAgyAccounts,
        params.settings.connectedServicesProfilePriorityByKey,
        quotaBadgesByKey,
        resolvedTerminalDisplay,
        selectableTerminalProfiles,
    ]);

    const popoverContent = React.useCallback(({ requestClose, maxHeight }: AgentInputContentPopoverRenderArgs) => {
        const options: SelectionListOption[] = [];

        if (isAgy) {
            const autoSelected = effectiveAgyAssignment?.mode !== 'account';
            options.push({
                id: 'agy-account:auto',
                label: t('sessionInfo.accountAuto'),
                subtitle: t('sessionInfo.accountAutoSubtitle'),
                icon: renderCheckIcon(autoSelected),
                onSelect: () => {
                        params.setAgentOptionStateForCurrentAgent(NEW_SESSION_AGY_ASSIGNMENT_OPTION_KEY, {
                            v: 1,
                            mode: 'auto',
                            assignedAtMs: Date.now(),
                        } satisfies AgyAccountAssignmentV1);
                    },
                });
                const agyTitleCounts = new Map<string, number>();
                for (const account of orderedAgyAccounts) {
                    const title = formatAgyAccountTitle(account);
                    agyTitleCounts.set(title, (agyTitleCounts.get(title) ?? 0) + 1);
                }
                for (const account of orderedAgyAccounts) {
                    const selected = effectiveAgyAssignment?.mode === 'account' && effectiveAgyAssignment.accountId === account.accountId;
                    const title = formatAgyAccountTitle(account);
                    const pct = formatAgyLowestRemainingPercent(account);
                    const prio = account.priority ?? 0;
                    const prioBadge = prio !== 0 ? t('connectedServices.overview.priorityBadge', { priority: String(prio) }) : null;
                    const disambiguator = (agyTitleCounts.get(title) ?? 0) > 1 && account.email && account.email !== title ? account.email : null;
                    const subtitleParts = [
                        disambiguator,
                        prioBadge,
                        pct ? `${pct} remaining` : null,
                    ].filter(Boolean);
                    const subtitle = subtitleParts.length > 0 ? subtitleParts.join(' · ') : undefined;
                    options.push({
                        id: `agy-account:${account.accountId}`,
                        label: title,
                        subtitle,
                        icon: renderCheckIcon(selected),
                        onSelect: () => {
                            params.setAgentOptionStateForCurrentAgent(NEW_SESSION_AGY_ASSIGNMENT_OPTION_KEY, {
                                v: 1,
                                mode: 'account',
                                accountId: account.accountId,
                                assignedAtMs: Date.now(),
                            } satisfies AgyAccountAssignmentV1);
                        },
                    });
                }
                options.push({
                    id: 'agy-account:manage',
                    label: t('sessionInfo.accountManage'),
                    icon: renderSettingsIcon(),
                    onSelect: () => {
                        params.router.push('/settings/connected-services');
                    },
                });
            } else if (isTerminalConnectedAgent) {
                const { mode, selectedProfile } = resolvedTerminalDisplay;
                if (selectableTerminalProfiles.length > 0) {
                    options.push({
                        id: 'terminal-account:auto',
                        label: t('sessionInfo.accountAuto'),
                        subtitle: t('sessionInfo.accountAutoSubtitle'),
                        icon: renderCheckIcon(mode === 'auto'),
                        onSelect: () => {
                            params.setAgentOptionStateForCurrentAgent(NEW_SESSION_TERMINAL_ASSIGNMENT_OPTION_KEY, {
                                v: 1,
                                mode: 'auto',
                                assignedAtMs: Date.now(),
                            } satisfies TerminalAccountAssignmentV1);
                        },
                    });
                }
                const terminalTitleCounts = new Map<string, number>();
                for (const { option } of selectableTerminalProfiles) {
                    const title = formatConnectedProfileOptionLabel(option);
                    terminalTitleCounts.set(title, (terminalTitleCounts.get(title) ?? 0) + 1);
                }
                for (const { serviceId, option } of selectableTerminalProfiles) {
                    const selected = mode === 'profile'
                        && selectedProfile?.serviceId === serviceId
                        && selectedProfile?.option.profileId === option.profileId;
                    const title = formatConnectedProfileOptionLabel(option);
                    const badges = quotaBadgesByKey[connectedServiceProfileKey({ serviceId, profileId: option.profileId })] ?? [];
                    const prio = resolveConnectedServiceProfilePriority({
                        prioritiesByKey: params.settings.connectedServicesProfilePriorityByKey,
                        serviceId,
                        profileId: option.profileId,
                    });
                    const prioBadge = prio !== 0 ? t('connectedServices.overview.priorityBadge', { priority: String(prio) }) : null;
                    const email = (option.providerEmail ?? '').trim();
                    const disambiguator = (terminalTitleCounts.get(title) ?? 0) > 1 && email && email !== title ? email : null;
                    const subtitleParts = [disambiguator, prioBadge].filter(Boolean);
                    options.push({
                        id: `terminal-account:${serviceId}:${option.profileId}`,
                        label: title,
                        subtitle: subtitleParts.length > 0 ? subtitleParts.join(' · ') : undefined,
                        icon: renderCheckIcon(selected),
                        rightAccessory: badges.length > 0 ? <ConnectedServiceQuotaBadgesView badges={badges} /> : undefined,
                        onSelect: () => {
                            params.setAgentOptionStateForCurrentAgent(NEW_SESSION_TERMINAL_ASSIGNMENT_OPTION_KEY, {
                                v: 1,
                                mode: 'profile',
                                serviceId,
                                profileId: option.profileId,
                                assignedAtMs: Date.now(),
                            } satisfies TerminalAccountAssignmentV1);
                        },
                    });
                }
                options.push({
                    id: 'terminal-account:native',
                    label: t('sessionInfo.accountNative'),
                    subtitle: t('sessionInfo.accountNativeSubtitle'),
                    icon: renderCheckIcon(mode === 'native'),
                    onSelect: () => {
                        params.setAgentOptionStateForCurrentAgent(NEW_SESSION_TERMINAL_ASSIGNMENT_OPTION_KEY, {
                            v: 1,
                            mode: 'native',
                            assignedAtMs: Date.now(),
                        } satisfies TerminalAccountAssignmentV1);
                    },
                });
                const primaryServiceId = resolvePrimaryServiceIdForTerminalAgent(normalizedAgentId as 'codex' | 'claude');
                options.push({
                    id: 'terminal-account:manage',
                    label: t('sessionInfo.accountManage'),
                    icon: renderSettingsIcon(),
                    onSelect: () => {
                        params.router.push({
                            pathname: '/settings/connected-services/[serviceId]',
                            params: { serviceId: primaryServiceId },
                        });
                    },
                });
            }

        return (
            <SelectionList
                rootStep={{
                    id: 'new-session-account-assignment',
                    title: t('sessionInfo.sessionAccount'),
                    sections: [{
                        kind: 'static',
                        id: 'accounts',
                        options,
                    }],
                }}
                onSelect={() => {
                    deferAgentInputPopoverClose(requestClose);
                }}
                onRequestClose={requestClose}
                maxHeight={maxHeight}
                heightBehavior={resolvePopoverSelectionListHeightBehavior()}
            />
        );
    }, [
        effectiveAgyAssignment,
        formatAgyAccountTitle,
        isAgy,
        isTerminalConnectedAgent,
        orderedAgyAccounts,
        params,
        quotaBadgesByKey,
        renderCheckIcon,
        renderSettingsIcon,
        resolvedTerminalDisplay,
        selectableTerminalProfiles,
    ]);

    const accountAssignmentChip = React.useMemo<AgentInputExtraActionChip | null>(() => {
        if (!chipData) return null;
        return createConnectedServicesAuthActionChip({
            label: chipData.label,
            stabilityKey: chipData.stabilityKey,
            authSource: chipData.authSource,
            connectedCount: chipData.count,
            popoverContent,
            maxHeightCap: 480,
            maxWidthCap: 460,
        });
    }, [chipData, popoverContent]);

    return {
        accountAssignmentChip,
        agyAccountAssignmentV1: effectiveAgyAssignment,
        terminalAccountAssignmentV1: effectiveTerminalAssignment,
        terminalConnectedServicesPayload,
    };
}
