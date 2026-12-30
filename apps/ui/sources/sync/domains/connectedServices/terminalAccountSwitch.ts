import {
    AGENTS_CORE,
    buildConnectedServiceProfileOptionsByServiceId,
    type ConnectedServicesProfileOption,
} from '@piggercode/agents';
import {
    ConnectedServiceBindingsV1Schema,
    TERMINAL_ACCOUNT_ASSIGN_RPC_METHOD,
    TERMINAL_ACCOUNT_SWITCH_CONFIRM_RPC_METHOD,
    THIRD_PARTY_CONNECTED_SERVICE_ID,
    TerminalAccountAssignmentV1Schema,
    TerminalAccountSwitchStateV1Schema,
    type AccountProfile,
    type ConnectedServiceId,
    type TerminalAccountAssignmentV1,
    type TerminalAccountSwitchStateV1,
    type TerminalRuntimeAccountSelectionV1,
} from '@piggercode/protocol';

import { t } from '@/text';

import { readAddressHost, resolveConnectedServiceProfileLabel } from './connectedServiceProfilePreferences';

export type { TerminalAccountAssignmentV1, TerminalAccountSwitchStateV1, TerminalRuntimeAccountSelectionV1 };

export const TERMINAL_ACCOUNT_ASSIGN_METHOD = TERMINAL_ACCOUNT_ASSIGN_RPC_METHOD;
export const TERMINAL_ACCOUNT_SWITCH_CONFIRM_METHOD = TERMINAL_ACCOUNT_SWITCH_CONFIRM_RPC_METHOD;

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

/** The account a session runs on, as its machine last wrote it down. */
export function readActiveTerminalConnectedSelection(
    metadata: unknown,
    agentId: 'codex' | 'claude',
): TerminalRuntimeAccountSelectionV1 | null {
    if (!metadata || typeof metadata !== 'object') return null;
    const parsed = ConnectedServiceBindingsV1Schema.safeParse(
        (metadata as Record<string, unknown>).connectedServices,
    );
    if (!parsed.success) return null;

    const { supportedServiceIds } = AGENTS_CORE[agentId].connectedServices;
    // The services a session does not use may stand beside its account as “native”.
    for (const serviceId of supportedServiceIds) {
        const entry = parsed.data.bindingsByServiceId[serviceId];
        const profileId = entry?.source === 'connected' ? entry.profileId?.trim() : undefined;
        if (profileId) return { kind: 'profile', serviceId, profileId };
    }
    return supportedServiceIds.some((serviceId) => parsed.data.bindingsByServiceId[serviceId]?.source === 'native')
        ? { kind: 'native' }
        : null;
}

/** Automatic assignment only ever picks a subscription: another account was somebody's choice, here or in the settings. */
export function isTerminalAccountChosen(
    agentId: 'codex' | 'claude',
    assignment: TerminalAccountAssignmentV1 | null,
    active: TerminalRuntimeAccountSelectionV1 | null,
): boolean {
    return assignment?.mode === 'profile'
        || (active?.kind === 'profile' && active.serviceId !== AGENTS_CORE[agentId].connectedServices.subscriptionServiceId);
}

export function formatConnectedProfileOptionLabel(
    option: Pick<ConnectedServicesProfileOption, 'profileId' | 'label' | 'providerEmail' | 'address'>,
): string {
    return option.label?.trim()
        || option.providerEmail?.trim()
        || (option.address && readAddressHost(option.address))
        || option.profileId;
}

export function resolveTerminalConnectedProfileLabel(params: Readonly<{
    connectedServicesV2: AccountProfile['connectedServicesV2'] | null | undefined;
    labelsByKey: Readonly<Record<string, string | undefined>> | null | undefined;
    serviceId?: ConnectedServiceId | null;
    profileId: string;
}>): string {
    const supportedServiceIds: readonly ConnectedServiceId[] = params.serviceId
        ? [params.serviceId]
        : Object.values(AGENTS_CORE).flatMap((core) => core.connectedServices?.supportedServiceIds ?? []);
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
    const { serviceId, profileId } = params;
    const name = serviceId && resolveConnectedServiceProfileLabel({ labelsByKey: params.labelsByKey ?? {}, serviceId, profileId });
    // The app makes the id of a third-party account: it says nothing to a person.
    return name || (serviceId === THIRD_PARTY_CONNECTED_SERVICE_ID ? t('connectedServices.serviceNames.thirdParty') : profileId);
}
