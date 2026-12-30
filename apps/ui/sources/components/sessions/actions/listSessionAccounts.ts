import type { AccountProfile, ConnectedServiceId } from '@piggercode/protocol';

import { getAgentCore, type AgentId } from '@/agents/catalog/catalog';
import {
    buildConnectedServiceProfileOptionsByServiceId,
    isConnectedServiceProfileOptionSelectable,
    type ConnectedServicesProfileOption,
} from '@/components/sessions/new/modules/connectedServicesNewSessionBindings';
import {
    readAddressHost,
    resolveConnectedServiceProfilePriority,
} from '@/sync/domains/connectedServices/connectedServiceProfilePreferences';
import { formatConnectedProfileOptionLabel } from '@/sync/domains/connectedServices/terminalAccountSwitch';
import { t } from '@/text';

export type SessionAccount = Readonly<{
    serviceId: ConnectedServiceId;
    option: ConnectedServicesProfileOption;
    title: string;
    subtitle: string | undefined;
}>;

/** The accounts a session of this agent can run on: the agent's services in their order, within each by priority. */
export function listSessionAccounts(params: Readonly<{
    agentId: AgentId;
    connectedServicesV2: AccountProfile['connectedServicesV2'];
    labelsByKey: Readonly<Record<string, string | undefined>> | null | undefined;
    prioritiesByKey: Readonly<Record<string, number | undefined>> | null | undefined;
}>): readonly SessionAccount[] {
    const agentCore = getAgentCore(params.agentId);
    const serviceIds = agentCore.connectedServices?.supportedServiceIds ?? [];
    if (serviceIds.length === 0) return [];

    const optionsByServiceId = buildConnectedServiceProfileOptionsByServiceId({
        accountProfileConnectedServicesV2: params.connectedServicesV2,
        agentCore,
        supportedConnectedServiceIds: serviceIds,
        labelsByKey: params.labelsByKey ?? {},
    });
    const accounts = serviceIds.flatMap((serviceId) => (optionsByServiceId[serviceId] ?? [])
        .filter(isConnectedServiceProfileOptionSelectable)
        .map((option) => ({
            serviceId,
            option,
            title: formatConnectedProfileOptionLabel(option),
            priority: resolveConnectedServiceProfilePriority({
                prioritiesByKey: params.prioritiesByKey, serviceId, profileId: option.profileId,
            }),
        }))
        .sort((a, b) => b.priority - a.priority));

    return accounts.map(({ serviceId, option, title, priority }) => {
        const email = (option.providerEmail ?? '').trim();
        const sharesTitle = accounts.some((other) => other.option !== option && other.title === title);
        const host = option.address ? readAddressHost(option.address) : null;
        const subtitle = [
            host !== title ? host : null,
            sharesTitle && email !== title ? email : null,
            priority !== 0 ? t('connectedServices.overview.priorityBadge', { priority: String(priority) }) : null,
        ].filter(Boolean).join(' · ');
        return { serviceId, option, title, subtitle: subtitle || undefined };
    });
}
