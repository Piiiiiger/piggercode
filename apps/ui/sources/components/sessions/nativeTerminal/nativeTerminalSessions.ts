import { resolveAgentIdFromSessionMetadata, resolveVendorResumeIdFromSessionMetadata } from '@piggercode/agents';
import {
    AgyAccountAssignmentV1Schema,
    ConnectedServiceBindingsV1Schema,
    SESSION_AUDIT_DISCUSSION_MODE_METADATA_KEY,
    SessionAuditDiscussionModeV1Schema,
    TerminalAccountAssignmentV1Schema,
    type SessionAuditMode,
} from '@piggercode/protocol';

import { agentSupportsNativeTerminalSessions, getAgentCore } from '@/agents/registry/registryCore';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { ResumeSessionOptions } from '@/sync/ops';

/**
 * Opens a session as a terminal: its CLI resumes the conversation the session has (whatever chat
 * backend it ran on before), or starts one when it never had any.
 */
export function buildTerminalReopenOptions(params: Readonly<{
    sessionId: string;
    session: Session;
    machineId: string;
    directory: string;
    serverId: string | null;
    auditDiscussionMode?: SessionAuditMode;
}>): ResumeSessionOptions | null {
    const metadata = params.session.metadata;
    const agentId = resolveAgentIdFromSessionMetadata(metadata);
    if (!agentId || !agentSupportsNativeTerminalSessions(agentId)) return null;
    const resume = resolveVendorResumeIdFromSessionMetadata(agentId, metadata);
    const metaRecord = metadata && typeof metadata === 'object' ? (metadata as unknown as Record<string, unknown>) : null;
    const agyAssign = AgyAccountAssignmentV1Schema.safeParse(metaRecord?.agyAccountAssignmentV1);
    const termAssign = TerminalAccountAssignmentV1Schema.safeParse(metaRecord?.terminalAccountAssignmentV1);
    const bindings = ConnectedServiceBindingsV1Schema.safeParse(metaRecord?.connectedServices);
    const persistedAuditMode = SessionAuditDiscussionModeV1Schema.safeParse(
        metaRecord?.[SESSION_AUDIT_DISCUSSION_MODE_METADATA_KEY],
    );
    const effectiveAuditMode =
        params.auditDiscussionMode
        ?? (persistedAuditMode.success ? persistedAuditMode.data.mode : undefined);
    const updatedAt = typeof metaRecord?.connectedServicesUpdatedAt === 'number' && Number.isFinite(metaRecord.connectedServicesUpdatedAt)
        ? metaRecord.connectedServicesUpdatedAt
        : undefined;
    return {
        sessionId: params.sessionId,
        machineId: params.machineId,
        directory: params.directory,
        backendTarget: { kind: 'builtInAgent', agentId: getAgentCore(agentId).cli.spawnAgent },
        ...(resume ? { resume } : {}),
        ...(params.serverId ? { serverId: params.serverId } : {}),
        ...(agyAssign.success ? { agyAccountAssignmentV1: agyAssign.data } : {}),
        ...(termAssign.success ? { terminalAccountAssignmentV1: termAssign.data } : {}),
        ...(bindings.success ? { connectedServices: bindings.data } : {}),
        ...(bindings.success && updatedAt !== undefined ? { connectedServicesUpdatedAt: updatedAt } : {}),
        ...(effectiveAuditMode ? { auditDiscussionMode: effectiveAuditMode } : {}),
    };
}
