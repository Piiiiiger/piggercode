import {
    AgyAccountAssignResponseV1Schema,
    AgyAccountAssignmentV1Schema,
    AgyAccountSwitchConfirmResponseV1Schema,
    type AgyAccountAssignmentV1,
} from '@piggercode/protocol';

import {
    AGY_ACCOUNT_ASSIGN_METHOD,
    AGY_ACCOUNT_SWITCH_CONFIRM_METHOD,
} from '@/sync/domains/connectedServices/agyAccountSwitch';
import { sessionRpcWithPreferredSessionScope } from '@/sync/runtime/orchestration/serverScopedRpc/sessionRpcWithPreferredSessionScope';
import { isRpcMethodNotAvailableError, isRpcMethodNotFoundError } from '@/sync/runtime/rpcErrors';
import { sync } from '@/sync/sync';

/**
 * `done`: the runner took the confirmation. `stale`: that request is gone or replaced (the banner follows the
 * metadata). `unsupported`: the machine's PiggerCode is too old to know the method. `failed`: nothing was sent
 * or answered, a retry is fine.
 */
export type AgyAccountSwitchConfirmResult = 'done' | 'stale' | 'unsupported' | 'failed';
export type SessionAccountAssignResult = 'done' | 'saved_for_reopen' | 'unsupported' | 'failed';

/** A later choice already stands: nothing is left to do. Any other refusal: the machine cannot take this kind of account. */
export function readAccountAssignAnswer(answer: Readonly<{ ok: true } | { ok: false; reason: string }>): SessionAccountAssignResult {
    return answer.ok || answer.reason === 'stale_assignment' ? 'done' : 'unsupported';
}

/** 「切换账号」: skips only the background-task check of a pending switch (CONTRACT: agy-autoswitch, D9). */
export async function confirmAgyAccountSwitch(input: Readonly<{
    sessionId: string;
    requestId: string;
}>): Promise<AgyAccountSwitchConfirmResult> {
    let response: unknown;
    try {
        response = await sessionRpcWithPreferredSessionScope<unknown, { requestId: string }>({
            sessionId: input.sessionId,
            method: AGY_ACCOUNT_SWITCH_CONFIRM_METHOD,
            payload: { requestId: input.requestId },
        });
    } catch (error) {
        return isRpcMethodNotAvailableError(error) || isRpcMethodNotFoundError(error)
            ? 'unsupported'
            : 'failed';
    }
    const parsed = AgyAccountSwitchConfirmResponseV1Schema.safeParse(response);
    if (!parsed.success) return 'failed';
    if (parsed.data.ok) return 'done';
    return parsed.data.reason === 'not_supported' ? 'unsupported' : 'stale';
}

export async function assignAgySessionAccount(input: Readonly<{
    sessionId: string;
    serverId?: string | null;
    active: boolean;
    assignment: AgyAccountAssignmentV1;
}>): Promise<SessionAccountAssignResult> {
    const saveToMetadata = async (): Promise<SessionAccountAssignResult> => {
        try {
            const updater = (metadata: Parameters<Parameters<typeof sync.patchSessionMetadataWithRetry>[1]>[0]) => {
                const prev = AgyAccountAssignmentV1Schema.safeParse(
                    (metadata as unknown as Record<string, unknown>)?.agyAccountAssignmentV1,
                );
                if (prev.success && prev.data.assignedAtMs > input.assignment.assignedAtMs) {
                    return metadata;
                }
                return {
                    ...metadata,
                    agyAccountAssignmentV1: input.assignment,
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
        const response = await sessionRpcWithPreferredSessionScope<unknown, { assignment: AgyAccountAssignmentV1 }>({
            sessionId: input.sessionId,
            ...(input.serverId ? { serverId: input.serverId } : {}),
            method: AGY_ACCOUNT_ASSIGN_METHOD,
            payload: { assignment: input.assignment },
        });
        const parsed = AgyAccountAssignResponseV1Schema.safeParse(response);
        return parsed.success ? readAccountAssignAnswer(parsed.data) : 'failed';
    } catch (error) {
        if (isRpcMethodNotFoundError(error)) return 'unsupported';
        if (isRpcMethodNotAvailableError(error)) return await saveToMetadata();
        return 'failed';
    }
}
