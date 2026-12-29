import { getAgentCore, type AgentId } from '@/agents/catalog/catalog';
import { buildOutgoingMessageMeta } from '@/sync/domains/messages/messageMeta';
import type { ModelMode, PermissionMode } from '@/sync/domains/permissions/permissionTypes';
import type { RawRecord } from '@/sync/typesRaw';

export function buildOutgoingUserTextRecord(params: Readonly<{
    text: string;
    sentFrom: string;
    displayText?: string;
    agentId: AgentId | null;
    modelMode?: ModelMode | null;
    permissionMode: PermissionMode;
    metaOverrides?: Record<string, unknown> | null;
}>): RawRecord {
    const agentCore = params.agentId ? getAgentCore(params.agentId) : null;
    const modelMode = params.modelMode || agentCore?.model.defaultMode || 'default';
    const model = agentCore?.model.supportsSelection && modelMode !== 'default'
        ? modelMode
        : undefined;
    return {
        role: 'user',
        content: { type: 'text', text: params.text },
        meta: {
            ...buildOutgoingMessageMeta({
                sentFrom: params.sentFrom,
                permissionMode: params.permissionMode || 'default',
                model,
                displayText: params.displayText,
            }),
            ...(params.metaOverrides ?? {}),
        },
    };
}
