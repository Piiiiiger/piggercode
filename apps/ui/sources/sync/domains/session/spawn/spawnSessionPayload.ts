import type { TerminalSpawnOptions } from '@/sync/domains/settings/terminalSettings';
import type { PermissionMode } from '@/sync/domains/permissions/permissionTypes';
import { buildCodexAgentRuntimeDescriptor, type CodexBackendMode } from '@piggercode/agents';
import type {
    AcpConfigOptionOverridesV1,
    AgentRuntimeDescriptorV1,
    AgyAccountAssignmentV1,
    BackendTargetRefV1,
    SessionAuditMode,
    SessionMcpSelectionV1,
    PendingFirstInputV1,
    TerminalAccountAssignmentV1,
} from '@piggercode/protocol';

import { buildCodexBackendTransportFields, type CodexBackendTransportFields } from '../codexBackendTransport';
import { readNonBlankSessionControlIdentifier } from '@/sync/domains/sessionControl/opaqueIdentifiers';

// Options for spawning a session
export interface SpawnSessionOptions {
    machineId: string;
    serverId?: string | null;
    directory: string;
    approvedNewDirectoryCreation?: boolean;
    backendTarget: BackendTargetRefV1;
    // Session-scoped profile identity (non-secret). Empty string means "no profile".
    profileId?: string;
    // Environment variables from AI backend profile
    // Accepts any environment variables - daemon will pass them to the agent process
    // Common variables include:
    // - ANTHROPIC_BASE_URL, ANTHROPIC_AUTH_TOKEN, ANTHROPIC_MODEL, ANTHROPIC_SMALL_FAST_MODEL
    // - OPENAI_API_KEY, OPENAI_BASE_URL, OPENAI_MODEL, OPENAI_API_TIMEOUT_MS
    // - AZURE_OPENAI_API_KEY, AZURE_OPENAI_ENDPOINT, AZURE_OPENAI_API_VERSION, AZURE_OPENAI_DEPLOYMENT_NAME
    // - TOGETHER_API_KEY, TOGETHER_MODEL
    // - API_TIMEOUT_MS, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC
    // - Custom variables (DEEPSEEK_*, Z_AI_*, etc.)
    environmentVariables?: Record<string, string>;
    resume?: string;
    spawnNonce?: string;
    /** Opaque UI-local identity for one explicit user launch attempt. */
    userAttemptId?: string;
    /** Fixed first-turn identity retained with spawn custody until follow-up settles. */
    firstTurnLocalId?: string;
    /** Fixed attachment follow-up identity retained with spawn custody until follow-up settles. */
    attachmentMessageLocalId?: string;
    /** One-shot first turn transferred to a compatible daemon as part of fresh-session custody. */
    pendingFirstInput?: PendingFirstInputV1;
    permissionMode?: PermissionMode;
    permissionModeUpdatedAt?: number;
    agentModeId?: string;
    agentModeUpdatedAt?: number;
    /**
     * Optional: seed a session-wide model override at spawn time.
     * This is persisted to session metadata so the model choice follows the session across devices.
     */
    modelId?: string;
    modelUpdatedAt?: number;
    sessionConfigOptionOverrides?: AcpConfigOptionOverridesV1;
    auditDiscussionMode?: SessionAuditMode;
    /**
     * Experimental: route Codex through ACP (codex-acp).
     * When enabled, Codex sessions use ACP instead of MCP.
     */
    experimentalCodexAcp?: boolean;
    codexBackendMode?: CodexBackendMode;
    agentRuntimeDescriptorV1?: AgentRuntimeDescriptorV1;
    terminal?: TerminalSpawnOptions | null;
    /**
     * Optional: per-session bindings to Happier Connected Services profiles.
     *
     * This payload must NOT include secrets. The daemon uses it to fetch sealed credentials from the cloud
     * and decrypt/materialize them locally for the provider runtime.
     */
    connectedServices?: unknown;
    connectedServicesUpdatedAt?: number;
    agyAccountAssignmentV1?: AgyAccountAssignmentV1;
    terminalAccountAssignmentV1?: TerminalAccountAssignmentV1;
    mcpSelection?: SessionMcpSelectionV1;
    /**
     * Internal daemon freshness barrier. Callers should normally omit this and let
     * `machineSpawnNewSession` capture a freshly flushed account-settings version.
     */
    accountSettingsVersionHint?: number;
}

export type SpawnHappySessionRpcParams = CodexBackendTransportFields & {
    type: 'spawn-in-directory'
    directory: string
    approvedNewDirectoryCreation?: boolean
    backendTarget: BackendTargetRefV1
    profileId?: string
    environmentVariables?: Record<string, string>
    resume?: string
    spawnNonce?: string
    pendingFirstInput?: PendingFirstInputV1
    agentRuntimeDescriptorV1?: AgentRuntimeDescriptorV1
    permissionMode?: PermissionMode
    permissionModeUpdatedAt?: number
    agentModeId?: string
    agentModeUpdatedAt?: number
    modelId?: string
    modelUpdatedAt?: number
    sessionConfigOptionOverrides?: AcpConfigOptionOverridesV1
    auditDiscussionMode?: SessionAuditMode
    terminal?: TerminalSpawnOptions
    /**
     * Every session runs as the agent's own CLI (Claude Code or Codex) in tmux, with nothing PiggerCode
     * adds, and the session view shows that terminal. Only machines whose daemon publishes
     * `daemonNativeTerminalSessionsSupported` receive a spawn at all (`machineSpawnNewSession`).
     */
    nativeTerminal: true
    connectedServices?: unknown
    connectedServicesUpdatedAt?: number
    agyAccountAssignmentV1?: AgyAccountAssignmentV1
    terminalAccountAssignmentV1?: TerminalAccountAssignmentV1
    mcpSelection?: SessionMcpSelectionV1
    /**
     * Internal daemon freshness barrier captured immediately before the RPC.
     */
    accountSettingsVersionHint?: number
};

export function buildSpawnHappySessionRpcParams(options: SpawnSessionOptions): SpawnHappySessionRpcParams {
    const {
        directory,
        approvedNewDirectoryCreation = false,
        backendTarget,
        environmentVariables,
        profileId,
        resume,
        spawnNonce,
        pendingFirstInput,
        permissionMode,
        permissionModeUpdatedAt,
        agentModeId,
        agentModeUpdatedAt,
        modelId,
        modelUpdatedAt,
        sessionConfigOptionOverrides,
        auditDiscussionMode,
        experimentalCodexAcp,
        codexBackendMode,
        agentRuntimeDescriptorV1,
        terminal,
        connectedServices,
        connectedServicesUpdatedAt,
        agyAccountAssignmentV1,
        terminalAccountAssignmentV1,
        mcpSelection,
        accountSettingsVersionHint,
    } = options;

    const normalizedModelId = readNonBlankSessionControlIdentifier(modelId) ?? '';
    const includeModelOverride =
        normalizedModelId.length > 0 &&
        normalizedModelId !== 'default' &&
        typeof modelUpdatedAt === 'number' &&
        Number.isFinite(modelUpdatedAt);
    const codexTransportFields = buildCodexBackendTransportFields({ codexBackendMode, experimentalCodexAcp, agentRuntimeDescriptorV1 });
    const canonicalCodexBackendMode = codexTransportFields.codexBackendMode;

    const params: SpawnHappySessionRpcParams = {
        type: 'spawn-in-directory',
        nativeTerminal: true,
        directory,
        approvedNewDirectoryCreation,
        backendTarget,
        profileId,
        environmentVariables,
        resume,
        ...(typeof spawnNonce === 'string' && spawnNonce.trim().length > 0
            ? { spawnNonce }
            : {}),
        ...(pendingFirstInput ? { pendingFirstInput } : {}),
        permissionMode,
        permissionModeUpdatedAt,
        ...(readNonBlankSessionControlIdentifier(agentModeId)
            ? {
                agentModeId: agentModeId!,
                ...(typeof agentModeUpdatedAt === 'number' && Number.isFinite(agentModeUpdatedAt)
                    ? { agentModeUpdatedAt }
                    : {}),
            }
            : {}),
        ...(includeModelOverride ? { modelId: normalizedModelId, modelUpdatedAt } : {}),
        ...(sessionConfigOptionOverrides ? { sessionConfigOptionOverrides } : {}),
        ...(auditDiscussionMode && auditDiscussionMode !== 'off' ? { auditDiscussionMode } : {}),
        ...codexTransportFields,
        ...(() => {
            if (agentRuntimeDescriptorV1) {
                return { agentRuntimeDescriptorV1 };
            }

            if (backendTarget.kind === 'builtInAgent' && backendTarget.agentId === 'codex' && canonicalCodexBackendMode) {
                return {
                    agentRuntimeDescriptorV1: buildCodexAgentRuntimeDescriptor({
                        backendMode: canonicalCodexBackendMode,
                        vendorSessionId: resume,
                    }),
                };
            }

            return {};
        })(),
        connectedServices,
        ...(typeof connectedServicesUpdatedAt === 'number' && Number.isFinite(connectedServicesUpdatedAt)
            ? { connectedServicesUpdatedAt }
            : {}),
        ...(agyAccountAssignmentV1 ? { agyAccountAssignmentV1 } : {}),
        ...(terminalAccountAssignmentV1 ? { terminalAccountAssignmentV1 } : {}),
        ...(mcpSelection ? { mcpSelection } : {}),
        ...(typeof accountSettingsVersionHint === 'number' && Number.isInteger(accountSettingsVersionHint) && accountSettingsVersionHint >= 0
            ? { accountSettingsVersionHint }
            : {}),
    };

    if (terminal) {
        params.terminal = terminal;
    }

    return params;
}
