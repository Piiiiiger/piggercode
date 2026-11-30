import {
    TerminalAccountAssignResponseV1Schema,
    TerminalAccountAssignmentV1Schema,
    TerminalAccountSwitchConfirmResponseV1Schema,
    type ConnectedServiceBindingsV1,
    type TerminalAccountAssignmentV1,
} from '@piggercode/protocol';

import {
    resolvePrimaryServiceIdForTerminalAgent,
    TERMINAL_ACCOUNT_ASSIGN_METHOD,
    TERMINAL_ACCOUNT_SWITCH_CONFIRM_METHOD,
} from '@/sync/domains/connectedServices/terminalAccountSwitch';
import type { AgyAccountSwitchConfirmResult, SessionAccountAssignResult } from '@/sync/ops/agyAccountSwitch';
import { sessionRpcWithPreferredSessionScope } from '@/sync/runtime/orchestration/serverScopedRpc/sessionRpcWithPreferredSessionScope';
import { isRpcMethodNotAvailableError, isRpcMethodNotFoundError } from '@/sync/runtime/rpcErrors';
import { sync } from '@/sync/sync';

export async function confirmTerminalAccountSwitch(input: Readonly<{
    sessionId: string;
    requestId: string;
}>): Promise<AgyAccountSwitchConfirmResult> {
    let response: unknown;
    try {
        response = await sessionRpcWithPreferredSessionScope<unknown, { requestId: string }>({
            sessionId: input.sessionId,
            method: TERMINAL_ACCOUNT_SWITCH_CONFIRM_METHOD,
            payload: { requestId: input.requestId },
        });
    } catch (error) {
        return isRpcMethodNotAvailableError(error) || isRpcMethodNotFoundError(error)
            ? 'unsupported'
            : 'failed';
    }
    const parsed = TerminalAccountSwitchConfirmResponseV1Schema.safeParse(response);
    if (!parsed.success) return 'failed';
    if (parsed.data.ok) return 'done';
    return parsed.data.reason === 'not_supported' ? 'unsupported' : 'stale';
}

export async function assignTerminalSessionAccount(input: Readonly<{
    sessionId: string;
    serverId?: string | null;
    active: boolean;
    agentId: 'codex' | 'claude';
    assignment: TerminalAccountAssignmentV1;
}>): Promise<SessionAccountAssignResult> {
    const saveToMetadata = async (): Promise<SessionAccountAssignResult> => {
        try {
            const updater = (metadata: Parameters<Parameters<typeof sync.patchSessionMetadataWithRetry>[1]>[0]) => {
                const record = (metadata as unknown as Record<string, unknown>) ?? {};
                const prev = TerminalAccountAssignmentV1Schema.safeParse(record.terminalAccountAssignmentV1);
                if (prev.success && prev.data.assignedAtMs > input.assignment.assignedAtMs) {
                    return metadata;
                }
                const prevUpdatedAt = typeof record.connectedServicesUpdatedAt === 'number' && Number.isFinite(record.connectedServicesUpdatedAt)
                    ? record.connectedServicesUpdatedAt
                    : 0;
                const nextUpdatedAt = Math.max(Date.now(), prevUpdatedAt + 1);
                const primaryServiceId = resolvePrimaryServiceIdForTerminalAgent(input.agentId);
                let nextBindings: ConnectedServiceBindingsV1 | undefined;
                if (input.assignment.mode === 'native') {
                    nextBindings = {
                        v: 1,
                        bindingsByServiceId: { [primaryServiceId]: { source: 'native' } },
                    };
                } else if (input.assignment.mode === 'profile') {
                    nextBindings = {
                        v: 1,
                        bindingsByServiceId: {
                            [input.assignment.serviceId]: {
                                source: 'connected',
                                selection: 'profile',
                                profileId: input.assignment.profileId,
                            },
                        },
                    };
                }
                return {
                    ...metadata,
                    terminalAccountAssignmentV1: input.assignment,
                    ...(nextBindings
                        ? { connectedServices: nextBindings, connectedServicesUpdatedAt: nextUpdatedAt }
                        : {}),
                } as typeof metadata;
            };
            if (input.serverId) {
                await sync.patchSessionMetadataWithRetry(input.sessionId, updater, { serverId: input.serverId });
            } else {
                await sync.patchSessionMetadataWithRetry(input.sessionId, updater);
            }
            return 'saved_for_reopen';
        } catch {
            return 'failed';
        }
    };

    if (!input.active) {
        return await saveToMetadata();
    }

    try {
        const response = await sessionRpcWithPreferredSessionScope<unknown, { assignment: TerminalAccountAssignmentV1 }>({
            sessionId: input.sessionId,
            ...(input.serverId ? { serverId: input.serverId } : {}),
            method: TERMINAL_ACCOUNT_ASSIGN_METHOD,
            payload: { assignment: input.assignment },
        });
        const parsed = TerminalAccountAssignResponseV1Schema.safeParse(response);
        if (!parsed.success) return 'failed';
        if (parsed.data.ok) return 'done';
        return parsed.data.reason === 'not_supported' ? 'unsupported' : 'done';
    } catch (error) {
        if (isRpcMethodNotFoundError(error)) return 'unsupported';
        if (isRpcMethodNotAvailableError(error)) return await saveToMetadata();
        return 'failed';
    }
}
