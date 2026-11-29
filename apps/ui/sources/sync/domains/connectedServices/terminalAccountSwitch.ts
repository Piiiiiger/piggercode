import {
    buildConnectedServiceProfileOptionsByServiceId,
    type ConnectedServicesProfileOption,
} from '@piggercode/agents';
import {
    ConnectedServiceBindingsV1Schema,
    TERMINAL_ACCOUNT_ASSIGN_RPC_METHOD,
    TERMINAL_ACCOUNT_SWITCH_CONFIRM_RPC_METHOD,
    TerminalAccountAssignmentV1Schema,
    TerminalAccountSwitchStateV1Schema,
    type AccountProfile,
    type ConnectedServiceId,
    type TerminalAccountAssignmentV1,
    type TerminalAccountSwitchStateV1,
    type TerminalRuntimeAccountSelectionV1,
} from '@piggercode/protocol';

export type { TerminalAccountAssignmentV1, TerminalAccountSwitchStateV1, TerminalRuntimeAccountSelectionV1 };

export const TERMINAL_ACCOUNT_ASSIGN_METHOD = TERMINAL_ACCOUNT_ASSIGN_RPC_METHOD;
export const TERMINAL_ACCOUNT_SWITCH_CONFIRM_METHOD = TERMINAL_ACCOUNT_SWITCH_CONFIRM_RPC_METHOD;

export function resolvePrimaryServiceIdForTerminalAgent(
    agentId: 'codex' | 'claude',
): Extract<ConnectedServiceId, 'openai-codex' | 'claude-subscription'> {
    return agentId === 'codex' ? 'openai-codex' : 'claude-subscription';
}

export function readTerminalAccountAssignment(metadata: unknown): TerminalAccountAssignmentV1 | null {
    if (!metadata || typeof metadata !== 'object') return null;
    const parsed = TerminalAccountAssignmentV1Schema.safeParse(
        (metadata as Record<string, unknown>).terminalAccountAssignmentV1,
    );
    return parsed.success ? parsed.data : null;
}

export function readTerminalAccountSwitch(metadata: unknown): TerminalAccountSwitchStateV1 | null {
    if (!metadata || typeof metadata !== 'object') return null;
    const parsed = TerminalAccountSwitchStateV1Schema.safeParse(
        (metadata as Record<string, unknown>).terminalAccountSwitchV1,
    );
    return parsed.success ? parsed.data : null;
}

export function readActiveTerminalConnectedSelection(
    metadata: unknown,
    agentId: 'codex' | 'claude',
): TerminalRuntimeAccountSelectionV1 | null {
    if (!metadata || typeof metadata !== 'object') return null;
    const parsed = ConnectedServiceBindingsV1Schema.safeParse(
        (metadata as Record<string, unknown>).connectedServices,
    );
    if (!parsed.success) return null;
    const primaryServiceId = resolvePrimaryServiceIdForTerminalAgent(agentId);
    const secondaryServiceId: ConnectedServiceId = agentId === 'codex' ? 'openai' : 'anthropic';

    for (const serviceId of [primaryServiceId, secondaryServiceId]) {
        const entry = parsed.data.bindingsByServiceId[serviceId];
        if (!entry) continue;
        if (entry.source === 'native') return { kind: 'native' };
        if (entry.source === 'connected' && typeof entry.profileId === 'string' && entry.profileId.trim()) {
            return {
                kind: 'profile',
                serviceId,
                profileId: entry.profileId.trim(),
            };
        }
    }
    return null;
}

export function formatConnectedProfileOptionLabel(
    option: Pick<ConnectedServicesProfileOption, 'profileId' | 'label' | 'providerEmail'>,
): string {
    const label = (option.label ?? '').trim();
    const email = (option.providerEmail ?? '').trim();
    if (label && email && label !== email) return `${label} · ${email}`;
    if (label) return label;
    if (email) return email;
    return option.profileId;
}

export function resolveTerminalConnectedProfileLabel(params: Readonly<{
    connectedServicesV2: AccountProfile['connectedServicesV2'] | null | undefined;
    labelsByKey: Readonly<Record<string, string | undefined>> | null | undefined;
    serviceId?: ConnectedServiceId | null;
    profileId: string;
}>): string {
    const supportedServiceIds: readonly ConnectedServiceId[] = params.serviceId
        ? [params.serviceId]
        : ['openai-codex', 'openai', 'claude-subscription', 'anthropic'];
    const byService = buildConnectedServiceProfileOptionsByServiceId({
        accountProfileConnectedServicesV2: params.connectedServicesV2 ?? [],
        agentCore: { connectedServices: { supportedServiceIds } },
        supportedConnectedServiceIds: supportedServiceIds,
        labelsByKey: params.labelsByKey ?? {},
    });
    for (const serviceId of supportedServiceIds) {
        const match = (byService[serviceId] ?? []).find((option) => option.profileId === params.profileId);
        if (match) return formatConnectedProfileOptionLabel(match);
    }
    return params.profileId;
}
