import type { Metadata } from '@/api/types';
import {
    LEGACY_ACP_SESSION_MODE_OVERRIDE_KEY,
    resolveMetadataStringOverrideStateV1,
    SESSION_MODE_OVERRIDE_KEY,
} from '@piggercode/agents';
import {
    AgyAccountAssignmentV1Schema,
    buildAcpSessionModeOverrideV1,
    buildModelOverrideV1,
    readSessionMcpSelectionV1FromMetadata,
    TerminalAccountAssignmentV1Schema,
    type SessionAttachMetadataIdentityPolicy,
} from '@piggercode/protocol';

type MetadataRecord = Record<string, unknown>;

/** Where the session lives. The process that reopens it may run somewhere else. */
const SESSION_IDENTITY_KEYS = [
    'path',
    'host',
    'homeDir',
    'happyHomeDir',
    'happyLibDir',
    'happyToolsDir',
    'machineId',
    'os',
    'version',
    'profileId',
    'flavor',
] as const satisfies readonly (keyof Metadata)[];

/**
 * The metadata of a session that a new process reopens: what the process knows about itself, over
 * what the session has. What was chosen for the session stays the session's: its permission mode,
 * agent mode, model and MCP selection are never taken from the process.
 */
export function mergeSessionMetadataForAttach(opts: Readonly<{
    current: Metadata;
    next: Metadata;
    nowMs: number;
    metadataKeysToUnsetOnAttach?: readonly string[];
    attachMetadataIdentityPolicy?: SessionAttachMetadataIdentityPolicy | null;
}>): Metadata {
    const current = opts.current as Metadata & MetadataRecord;
    const merged = {
        ...opts.current,
        ...opts.next,
        lifecycleState: 'running',
        lifecycleStateSince: opts.nowMs,
    } as Metadata & MetadataRecord;
    const setOrDelete = (key: string, value: unknown): void => {
        if (value === undefined || value === null) delete merged[key];
        else (merged as MetadataRecord)[key] = value;
    };

    if (opts.attachMetadataIdentityPolicy !== 'replace_with_runtime_identity') {
        for (const key of SESSION_IDENTITY_KEYS) {
            if (current[key] !== undefined && current[key] !== null) setOrDelete(key, current[key]);
        }
    }
    for (const key of ['workspaceId', 'workspaceLocationId', 'workspaceCheckoutId']) delete merged[key];
    for (const key of opts.metadataKeysToUnsetOnAttach ?? []) delete merged[key];

    const permissionMode = current.permissionMode || null;
    setOrDelete('permissionMode', permissionMode);
    // A missing timestamp stays missing: a stamp made here would outrank what a message chose.
    setOrDelete('permissionModeUpdatedAt', permissionMode ? numberOrNull(current.permissionModeUpdatedAt) : null);

    const agentMode = readOverride(current[SESSION_MODE_OVERRIDE_KEY] ?? current[LEGACY_ACP_SESSION_MODE_OVERRIDE_KEY], 'modeId');
    const agentModeOverride = agentMode && buildAcpSessionModeOverrideV1({ updatedAt: agentMode.updatedAt, modeId: agentMode.value });
    setOrDelete(SESSION_MODE_OVERRIDE_KEY, agentModeOverride);
    setOrDelete(LEGACY_ACP_SESSION_MODE_OVERRIDE_KEY, agentModeOverride);

    const model = readOverride(current.modelOverrideV1, 'modelId');
    // An explicit clear is a choice too. Erased, it would read as "never set", and a selection some
    // device still holds would become the newest opinion again.
    const modelIntent = model ? null : resolveMetadataStringOverrideStateV1(opts.current, 'modelOverrideV1', 'modelId');
    setOrDelete('modelOverrideV1', model
        ? buildModelOverrideV1({ updatedAt: model.updatedAt, modelId: model.value })
        : modelIntent?.state === 'cleared' ? { v: 1, updatedAt: modelIntent.updatedAt, modelId: null } : null);

    setOrDelete('mcpSelectionV1', readSessionMcpSelectionV1FromMetadata(opts.current));
    // The process that starts now runs with the desired MCP selection, so no restart is due for it.
    delete merged.mcpSelectionRestartRequiredV1;

    setOrDelete('agyAccountAssignmentV1', newest(
        AgyAccountAssignmentV1Schema.safeParse(opts.current.agyAccountAssignmentV1).data,
        AgyAccountAssignmentV1Schema.safeParse(opts.next.agyAccountAssignmentV1).data,
    ));
    setOrDelete('terminalAccountAssignmentV1', newest(
        TerminalAccountAssignmentV1Schema.safeParse(opts.current.terminalAccountAssignmentV1).data,
        TerminalAccountAssignmentV1Schema.safeParse(opts.next.terminalAccountAssignmentV1).data,
    ));

    if (opts.current.connectedServices && opts.next.connectedServices) {
        const currentAt = numberOrNull(opts.current.connectedServicesUpdatedAt);
        const nextAt = numberOrNull(opts.next.connectedServicesUpdatedAt);
        if (currentAt !== null && (nextAt === null || currentAt > nextAt)) {
            merged.connectedServices = opts.current.connectedServices;
            merged.connectedServicesUpdatedAt = currentAt;
        }
    }

    return merged;
}

function numberOrNull(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** A choice the session records together with when it was made. */
function readOverride(raw: unknown, key: 'modeId' | 'modelId'): Readonly<{ value: string; updatedAt: number }> | null {
    if (!raw || typeof raw !== 'object') return null;
    const { [key]: value, updatedAt } = raw as MetadataRecord;
    const at = numberOrNull(updatedAt);
    return typeof value === 'string' && value && at !== null ? { value, updatedAt: at } : null;
}

function newest<T extends Readonly<{ assignedAtMs: number }>>(current: T | undefined, next: T | undefined): T | undefined {
    if (current && next) return next.assignedAtMs > current.assignedAtMs ? next : current;
    return next ?? current;
}
