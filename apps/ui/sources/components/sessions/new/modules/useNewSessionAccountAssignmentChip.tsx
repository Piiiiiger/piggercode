import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import {
    AgyAccountAssignmentV1Schema,
    type AccountProfile,
    type AgyAccountAssignmentV1,
    type TerminalAccountAssignmentV1,
} from '@piggercode/protocol';

import { getAgentCore, type AgentId } from '@/agents/catalog/catalog';
import { listSessionAccounts } from '@/components/sessions/actions/listSessionAccounts';
import type { AgentInputExtraActionChip, AgentInputStatusBadge } from '@/components/sessions/agentInput/agentInputContracts';
import {
    AgentInputContentPopover,
    type AgentInputContentPopoverRenderArgs,
} from '@/components/sessions/agentInput/components/AgentInputContentPopover';
import { createConnectedServicesAuthActionChip } from '@/components/sessions/agentInput/definitions/createConnectedServicesAuthActionChip';
import { deferAgentInputPopoverClose } from '@/components/sessions/agentInput/selection/deferAgentInputPopoverClose';
import {
    NEW_SESSION_TERMINAL_ASSIGNMENT_OPTION_KEY,
    type NewSessionAccountChoice,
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
    resolveConnectedServiceProfileLabel,
} from '@/sync/domains/connectedServices/connectedServiceProfilePreferences';
import { formatConnectedProfileOptionLabel } from '@/sync/domains/connectedServices/terminalAccountSwitch';
import { t } from '@/text';

export const NEW_SESSION_AGY_ASSIGNMENT_OPTION_KEY = 'agyAccountAssignmentV1' as const;

const ACCOUNT_MENU_SIZE = { maxHeightCap: 480, maxWidthCap: 460, scrollEnabled: false } as const;

/** The account of a new session: a button that shows and changes it, and what it costs while somebody sends a bill. */
export function useNewSessionAccountAssignmentChip(params: Readonly<{
    agentId: AgentId;
    targetMachineId: string | null;
    connectedServicesFeatureEnabled: boolean;
    accountProfileConnectedServicesV2: AccountProfile['connectedServicesV2'];
    /** What the page decided (`resolveNewSessionAccountChoice`). */
    accountChoice: NewSessionAccountChoice;
    agentOptionState: Record<string, unknown> | null;
    settings: {
        connectedServicesProfileLabelByKey: Record<string, string | undefined>;
        connectedServicesProfilePriorityByKey?: Record<string, number | undefined>;
    };
    router: {
        push: (path: string | { pathname: string; params?: Record<string, string> }) => void;
    };
    setAgentOptionStateForCurrentAgent: (key: string, value: unknown) => void;
    /** The person leaves a third party's service, and with it the names of its models. */
    onThirdPartyLeft: () => void;
}>): Readonly<{
    accountAssignmentChip: AgentInputExtraActionChip | null;
    accountCostBadge: AgentInputStatusBadge | null;
    agyAccountAssignmentV1: AgyAccountAssignmentV1 | null;
}> {
    const { theme } = useUnistyles();
    const {
        accountChoice,
        accountProfileConnectedServicesV2,
        agentId,
        agentOptionState,
        connectedServicesFeatureEnabled,
        onThirdPartyLeft,
        router,
        setAgentOptionStateForCurrentAgent,
        targetMachineId,
    } = params;
    const labelsByKey = params.settings.connectedServicesProfileLabelByKey;
    const prioritiesByKey = params.settings.connectedServicesProfilePriorityByKey;
    const isAgy = agentId === 'agy';
    const subscriptionServiceId = getAgentCore(agentId).connectedServices?.subscriptionServiceId ?? null;

    const agyAccounts = useMachineAgyAccounts(targetMachineId, isAgy);
    const orderedAgyAccounts = React.useMemo(
        () => [...agyAccounts].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0)),
        [agyAccounts],
    );

    const sessionAccounts = React.useMemo(() => (connectedServicesFeatureEnabled
        ? listSessionAccounts({ agentId, connectedServicesV2: accountProfileConnectedServicesV2, labelsByKey, prioritiesByKey })
        : []
    ), [accountProfileConnectedServicesV2, agentId, connectedServicesFeatureEnabled, labelsByKey, prioritiesByKey]);
    const quotaRequestProfiles = React.useMemo(
        () => sessionAccounts.map(({ serviceId, option }) => ({
            serviceId,
            profileId: option.profileId,
            credentialHealthStatus: option.status,
        })),
        [sessionAccounts],
    );
    const quotaBadgesByKey = useConnectedServiceQuotaBadges(quotaRequestProfiles);

    const chosenAccount = accountChoice.account;
    const chosenAccountName = React.useMemo(() => {
        if (!chosenAccount) return null;
        return chosenAccount.option
            ? formatConnectedProfileOptionLabel(chosenAccount.option)
            : resolveConnectedServiceProfileLabel({ labelsByKey, serviceId: chosenAccount.serviceId, profileId: chosenAccount.profileId })
                ?? chosenAccount.profileId;
    }, [chosenAccount, labelsByKey]);

    const agyAssignment = React.useMemo<AgyAccountAssignmentV1 | null>(() => {
        if (!isAgy) return null;
        const stored = AgyAccountAssignmentV1Schema.safeParse(agentOptionState?.[NEW_SESSION_AGY_ASSIGNMENT_OPTION_KEY]).data ?? null;
        if (stored?.mode !== 'account') return stored;
        return agyAccounts.length === 0 || agyAccounts.some((account) => account.accountId === stored.accountId) ? stored : null;
    }, [agentOptionState, agyAccounts, isAgy]);

    const formatAgyAccountTitle = React.useCallback((account: Readonly<{
        accountId: string;
        accountEntry?: string;
        email?: string | null;
    }>): string => agyAccountLabel({
        accountId: account.accountId,
        email: account.email,
        label: resolveAgyAccountRemark({
            labelsByKey,
            machineId: targetMachineId,
            accountId: account.accountId,
            accountEntry: account.accountEntry,
        }),
    }), [labelsByKey, targetMachineId]);

    const chipData = React.useMemo(() => {
        if (isAgy) {
            if (agyAccounts.length === 0) return null;
            const selectedAccount = agyAssignment?.mode === 'account'
                ? agyAccounts.find((a) => a.accountId === agyAssignment.accountId) ?? null
                : null;
            return {
                label: selectedAccount ? formatAgyAccountTitle(selectedAccount) : t('sessionInfo.accountAuto'),
                count: agyAccounts.length,
                stabilityKey: JSON.stringify({
                    agent: agentId,
                    sel: agyAssignment?.mode === 'account' ? agyAssignment.accountId : 'auto',
                    accounts: orderedAgyAccounts.map((a) => [
                        a.accountId,
                        a.email,
                        formatAgyAccountTitle(a),
                        a.priority ?? 0,
                        formatAgyLowestRemainingPercent(a),
                    ]),
                }),
            };
        }
        if (!subscriptionServiceId) return null;

        // Sessions never run on the server's own CLI login: with no account chosen, PiggerCode chooses one.
        const label = chosenAccount?.unavailable ? t('sessionInfo.accountUnavailable')
            : chosenAccountName ?? (sessionAccounts.length > 0
                ? t('sessionInfo.accountAuto')
                : t('connectedServices.authModal.notConnectedTitle'));
        return {
            label,
            count: sessionAccounts.length,
            stabilityKey: JSON.stringify({
                agent: agentId,
                label,
                automatic: accountChoice.automatic,
                chosen: chosenAccount && !accountChoice.automatic ? [chosenAccount.serviceId, chosenAccount.profileId] : null,
                accounts: sessionAccounts.map(({ serviceId, option, title, subtitle }) => [
                    serviceId,
                    option.profileId,
                    title,
                    subtitle,
                    quotaBadgesByKey[connectedServiceProfileKey({ serviceId, profileId: option.profileId })]?.map((b) => b.text) ?? [],
                ]),
            }),
        };
    }, [
        accountChoice.automatic,
        agentId,
        agyAccounts,
        agyAssignment,
        chosenAccount,
        chosenAccountName,
        formatAgyAccountTitle,
        isAgy,
        orderedAgyAccounts,
        quotaBadgesByKey,
        sessionAccounts,
        subscriptionServiceId,
    ]);

    const popoverContent = React.useCallback(({ requestClose, maxHeight }: AgentInputContentPopoverRenderArgs) => {
        const options: SelectionListOption[] = [];
        const renderCheckIcon = (selected: boolean) => normalizeNodeForView(
            <Icon name={selected ? 'check-circle' : 'circle'} size={20} color={theme.colors.accent.blue} />,
        );
        const renderSettingsIcon = () => normalizeNodeForView(
            <Icon name="sliders-horizontal" size={20} color={theme.colors.text.tertiary} />,
        );

        if (isAgy) {
            const assign = (assignment: AgyAccountAssignmentV1) => {
                setAgentOptionStateForCurrentAgent(NEW_SESSION_AGY_ASSIGNMENT_OPTION_KEY, assignment);
            };
            options.push({
                id: 'agy-account:auto',
                label: t('sessionInfo.accountAuto'),
                subtitle: t('sessionInfo.accountAutoSubtitle'),
                icon: renderCheckIcon(agyAssignment?.mode !== 'account'),
                onSelect: () => assign({ v: 1, mode: 'auto', assignedAtMs: Date.now() }),
            });
            const agyTitleCounts = new Map<string, number>();
            for (const account of orderedAgyAccounts) {
                const title = formatAgyAccountTitle(account);
                agyTitleCounts.set(title, (agyTitleCounts.get(title) ?? 0) + 1);
            }
            for (const account of orderedAgyAccounts) {
                const title = formatAgyAccountTitle(account);
                const pct = formatAgyLowestRemainingPercent(account);
                const prio = account.priority ?? 0;
                const subtitle = [
                    (agyTitleCounts.get(title) ?? 0) > 1 && account.email && account.email !== title ? account.email : null,
                    prio !== 0 ? t('connectedServices.overview.priorityBadge', { priority: String(prio) }) : null,
                    pct ? t('connectedServices.quota.remaining', { percent: pct }) : null,
                ].filter(Boolean).join(' · ');
                options.push({
                    id: `agy-account:${account.accountId}`,
                    label: title,
                    subtitle: subtitle || undefined,
                    icon: renderCheckIcon(agyAssignment?.mode === 'account' && agyAssignment.accountId === account.accountId),
                    onSelect: () => assign({ v: 1, mode: 'account', accountId: account.accountId, assignedAtMs: Date.now() }),
                });
            }
            options.push({
                id: 'agy-account:manage',
                label: t('sessionInfo.accountManage'),
                icon: renderSettingsIcon(),
                onSelect: () => router.push('/settings/connected-services'),
            });
        } else if (subscriptionServiceId) {
            const assign = (assignment: TerminalAccountAssignmentV1, address?: string) => {
                if (chosenAccount?.option?.address && chosenAccount.option.address !== address) onThirdPartyLeft();
                setAgentOptionStateForCurrentAgent(NEW_SESSION_TERMINAL_ASSIGNMENT_OPTION_KEY, assignment);
            };
            if (sessionAccounts.length > 0) {
                options.push({
                    id: 'terminal-account:auto',
                    label: t('sessionInfo.accountAuto'),
                    subtitle: t('sessionInfo.accountAutoSubtitle'),
                    icon: renderCheckIcon(accountChoice.automatic),
                    onSelect: () => assign({ v: 1, mode: 'auto', assignedAtMs: Date.now() }),
                });
            }
            for (const { serviceId, option, title, subtitle } of sessionAccounts) {
                const badges = quotaBadgesByKey[connectedServiceProfileKey({ serviceId, profileId: option.profileId })] ?? [];
                options.push({
                    id: `terminal-account:${serviceId}:${option.profileId}`,
                    label: title,
                    subtitle,
                    icon: renderCheckIcon(!accountChoice.automatic
                        && chosenAccount?.serviceId === serviceId && chosenAccount.profileId === option.profileId),
                    rightAccessory: badges.length > 0 ? <ConnectedServiceQuotaBadgesView badges={badges} /> : undefined,
                    onSelect: () => assign({
                        v: 1, mode: 'profile', serviceId, profileId: option.profileId, assignedAtMs: Date.now(),
                    }, option.address),
                });
            }
            options.push({
                id: 'terminal-account:manage',
                label: t('sessionInfo.accountManage'),
                icon: renderSettingsIcon(),
                onSelect: () => router.push({
                    pathname: '/settings/connected-services/[serviceId]',
                    params: { serviceId: subscriptionServiceId },
                }),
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
        accountChoice.automatic,
        agyAssignment,
        chosenAccount,
        formatAgyAccountTitle,
        isAgy,
        onThirdPartyLeft,
        orderedAgyAccounts,
        quotaBadgesByKey,
        router,
        sessionAccounts,
        setAgentOptionStateForCurrentAgent,
        subscriptionServiceId,
        theme.colors.accent.blue,
        theme.colors.text.tertiary,
    ]);

    const accountAssignmentChip = React.useMemo<AgentInputExtraActionChip | null>(() => {
        if (!chipData) return null;
        return createConnectedServicesAuthActionChip({
            label: chipData.label,
            stabilityKey: chipData.stabilityKey,
            connectedCount: chipData.count,
            popoverContent,
            ...ACCOUNT_MENU_SIZE,
        });
    }, [chipData, popoverContent]);

    const billing = chosenAccount?.unavailable ? null : chosenAccount?.billing ?? null;
    const accountCostBadge = React.useMemo<AgentInputStatusBadge | null>(() => {
        if (!billing || chosenAccountName === null) return null;
        return {
            key: 'account-cost',
            testID: 'new-session-account-cost',
            label: t(
                billing === 'thirdParty' ? 'sessionInfo.accountBilledByThirdParty' : 'sessionInfo.accountBilledByUse',
                { account: chosenAccountName },
            ),
            icon: (tint) => <Icon name="currency-dollar" size={14} color={tint} />,
            renderPopover: ({ open, anchorRef, onRequestClose }) => (
                <AgentInputContentPopover
                    open={open}
                    anchorRef={anchorRef}
                    content={popoverContent}
                    onRequestClose={onRequestClose}
                    {...ACCOUNT_MENU_SIZE}
                />
            ),
        };
    }, [billing, chosenAccountName, popoverContent]);

    return {
        accountAssignmentChip,
        accountCostBadge,
        agyAccountAssignmentV1: agyAssignment,
    };
}
