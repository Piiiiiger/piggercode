/**
 * Session Metadata Factory
 *
 * Creates session state and metadata objects for all backends (Claude Code, Codex).
 * This follows DRY principles by providing a single implementation for all backends.
 *
 * @module createSessionMetadata
 */

import os from 'node:os';
import { readProcessInstanceFingerprintSync } from '@piggercode/cli-common/processInstance';
import { resolve } from 'node:path';

import {
    computeNextMetadataConfigOptionOverrideV1,
    LEGACY_ACP_SESSION_MODE_OVERRIDE_KEY,
    SESSION_MODE_OVERRIDE_KEY,
} from '@piggercode/agents';
import {
    AcpConfigOptionOverridesV1Schema,
    buildAcpSessionModeOverrideV1,
    buildModelOverrideV1,
    parseSessionMcpSelectionV1Json,
    SESSION_AUDIT_DISCUSSION_MODE_METADATA_KEY,
    SessionAuditModeSchema,
} from '@piggercode/protocol';

import type { AgentState, Metadata, PermissionMode } from '@/api/types';
import { configuration } from '@/configuration';
import { projectPath } from '@/projectPath';
import { logger } from '@/ui/logger';
import packageJson from '../../../package.json';
import type { TerminalRuntimeFlags } from '@/terminal/runtime/terminalRuntimeFlags';
import { buildTerminalMetadataFromRuntimeFlags } from '@/terminal/runtime/terminalMetadata';
import { resolveRequestedSessionDirectory } from './resolveRequestedSessionDirectory';
import { readSessionNativeEnvironment, type SessionNativeEnvironment } from './sessionNativeEnvironment';
import {
    PIGGERCODE_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY,
    parseSessionConnectedServicesBindingsJson,
} from './sessionConnectedServicesBindingsEnv';
import {
    PIGGERCODE_SESSION_CONNECTED_SERVICE_MATERIALIZATION_IDENTITY_ENV_KEY,
    parseSessionConnectedServiceMaterializationIdentityJson,
} from './sessionConnectedServiceMaterializationIdentityEnv';
import { readNonBlankSessionControlIdentifier } from '@/agent/runtime/sessionControlIdentifiers';
import { buildSessionWorkspaceLocationFromEnvironment } from './sessionWorkspaceLocation';
import {
    PIGGERCODE_SESSION_CONNECTED_SERVICE_BROKER_SELECTION_IDENTITY_ENV_KEY,
    readSessionConnectedServiceBrokerSelectionIdentity,
} from './sessionConnectedServiceBrokerSelectionIdentityEnv';
import {
    PIGGERCODE_SESSION_AGY_ACCOUNT_ASSIGNMENT_ENV_KEY,
    PIGGERCODE_SESSION_CONNECTED_SERVICES_UPDATED_AT_ENV_KEY,
    PIGGERCODE_SESSION_TERMINAL_ACCOUNT_ASSIGNMENT_ENV_KEY,
    parseSessionAgyAccountAssignmentJson,
    parseSessionConnectedServicesUpdatedAtEnv,
    parseSessionTerminalAccountAssignmentJson,
} from './sessionAccountAssignmentEnv';

/**
 * Backend flavor identifier for session metadata.
 */
export type BackendFlavor = string;

/**
 * Options for creating session metadata.
 */
export interface CreateSessionMetadataOptions {
    /** Backend flavor (claude, codex) */
    flavor: BackendFlavor;
    /** Provider-selected non-secret native directory overrides for later resume. */
    nativeAgentEnvironment?: SessionNativeEnvironment;
    /** Machine ID for server identification */
    machineId: string;
    /** Working directory for the session (defaults to process.cwd()). */
    directory?: string;
    /** How the session was started */
    startedBy?: 'daemon' | 'terminal';
    /** Internal terminal runtime flags passed by the spawner (daemon/tmux wrapper). */
    terminalRuntime?: TerminalRuntimeFlags | null;
    /** Initial permission mode to publish for the session (optional) */
    permissionMode?: PermissionMode;
    /** Timestamp (ms) for permissionMode, used for arbitration across devices (optional) */
    permissionModeUpdatedAt?: number;
    /** ACP session mode override to publish for the session (optional; ACP backends only) */
    agentModeId?: string;
    /** Timestamp (ms) for agentModeId, used for arbitration across devices (optional) */
    agentModeUpdatedAt?: number;
    /** Model override to publish for the session (optional) */
    modelId?: string;
    /** Timestamp (ms) for modelId, used for arbitration across devices (optional) */
    modelUpdatedAt?: number;
    /** Generic ACP transport marker for sessions that run through an ACP backend. */
    acpProviderId?: string;
}

function consumeSessionEnv(
    name:
        | 'PIGGERCODE_SESSION_CONFIG_OPTION_OVERRIDES_JSON'
        | 'PIGGERCODE_SESSION_MCP_SELECTION_JSON'
        | typeof PIGGERCODE_SESSION_CONNECTED_SERVICE_BROKER_SELECTION_IDENTITY_ENV_KEY
        | typeof PIGGERCODE_SESSION_CONNECTED_SERVICE_MATERIALIZATION_IDENTITY_ENV_KEY
        | typeof PIGGERCODE_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY
        | typeof PIGGERCODE_SESSION_CONNECTED_SERVICES_UPDATED_AT_ENV_KEY
        | typeof PIGGERCODE_SESSION_AGY_ACCOUNT_ASSIGNMENT_ENV_KEY
        | typeof PIGGERCODE_SESSION_TERMINAL_ACCOUNT_ASSIGNMENT_ENV_KEY
        | 'PIGGERCODE_SESSION_AUDIT_DISCUSSION_MODE',
): string | null {
    const raw = process.env[name];
    delete process.env[name];
    return typeof raw === 'string' && raw.trim().length > 0 ? raw : null;
}

function parseSessionConfigOptionOverridesFromEnvironment(): ReturnType<typeof AcpConfigOptionOverridesV1Schema.parse> | null {
    const raw = consumeSessionEnv('PIGGERCODE_SESSION_CONFIG_OPTION_OVERRIDES_JSON');
    if (raw === null) {
        return null;
    }

    try {
        const parsed = JSON.parse(raw);
        const validated = AcpConfigOptionOverridesV1Schema.safeParse(parsed);
        return validated.success ? validated.data : null;
    } catch {
        return null;
    }
}

function applySessionConfigOptionOverridesToMetadata(
    metadata: Metadata,
    overrides: ReturnType<typeof AcpConfigOptionOverridesV1Schema.parse> | null,
): Metadata {
    if (!overrides) return metadata;

    let nextMetadata = metadata as Record<string, unknown>;
    for (const [configId, entry] of Object.entries(overrides.overrides)) {
        nextMetadata = computeNextMetadataConfigOptionOverrideV1({
            metadata: nextMetadata,
            configId,
            value: entry.value,
            updatedAt: entry.updatedAt,
        });
    }

    return nextMetadata as Metadata;
}

/**
 * Result containing both state and metadata for session creation.
 */
export interface SessionMetadataResult {
    /** Agent state for session */
    state: AgentState;
    /** Session metadata */
    metadata: Metadata;
}

/**
 * Creates session state and metadata for backend agents.
 *
 * This utility consolidates the common session metadata creation logic used by
 * agent backends, ensuring consistency across all backend implementations.
 *
 * @param opts - Options specifying flavor, machineId, and startedBy
 * @returns Object containing state and metadata for session creation
 *
 * @example
 * ```typescript
 * const { state, metadata } = createSessionMetadata({
 *     flavor: 'codex',
 *     machineId: settings.machineId,
 *     startedBy: opts.startedBy
 * });
 *
 * const response = await api.getOrCreateSession({ tag: sessionTag, metadata, state });
 * ```
 */
export function createSessionMetadata(opts: CreateSessionMetadataOptions): SessionMetadataResult {
    const state: AgentState = {
        controlledByUser: false,
    };

    const profileIdEnv = process.env.PIGGERCODE_SESSION_PROFILE_ID;
    const profileId = profileIdEnv === undefined ? undefined : (profileIdEnv.trim() || null);
    const mcpSelection = parseSessionMcpSelectionV1Json(consumeSessionEnv('PIGGERCODE_SESSION_MCP_SELECTION_JSON'));
    const connectedServices = parseSessionConnectedServicesBindingsJson(
        consumeSessionEnv(PIGGERCODE_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY),
    );
    const connectedServiceMaterializationIdentityV1 = parseSessionConnectedServiceMaterializationIdentityJson(
        consumeSessionEnv(PIGGERCODE_SESSION_CONNECTED_SERVICE_MATERIALIZATION_IDENTITY_ENV_KEY),
    );
    const connectedServiceBrokerSelectionIdentityV1 = readSessionConnectedServiceBrokerSelectionIdentity(
        consumeSessionEnv(PIGGERCODE_SESSION_CONNECTED_SERVICE_BROKER_SELECTION_IDENTITY_ENV_KEY),
    );
    const connectedServicesUpdatedAt = parseSessionConnectedServicesUpdatedAtEnv(
        consumeSessionEnv(PIGGERCODE_SESSION_CONNECTED_SERVICES_UPDATED_AT_ENV_KEY),
    );
    const agyAccountAssignmentV1 = parseSessionAgyAccountAssignmentJson(
        consumeSessionEnv(PIGGERCODE_SESSION_AGY_ACCOUNT_ASSIGNMENT_ENV_KEY),
    );
    const terminalAccountAssignmentV1 = parseSessionTerminalAccountAssignmentJson(
        consumeSessionEnv(PIGGERCODE_SESSION_TERMINAL_ACCOUNT_ASSIGNMENT_ENV_KEY),
    );
    const rawAuditMode = consumeSessionEnv('PIGGERCODE_SESSION_AUDIT_DISCUSSION_MODE');
    const parsedAuditMode = rawAuditMode ? SessionAuditModeSchema.safeParse(rawAuditMode.trim()) : null;
    const initialAuditDiscussionMode =
        parsedAuditMode?.success && parsedAuditMode.data !== 'off' ? parsedAuditMode.data : null;
    const sessionConfigOptionOverrides = parseSessionConfigOptionOverridesFromEnvironment();
    const sessionPath = resolveRequestedSessionDirectory({ requestedDirectory: opts.directory });
    const sessionWorkspaceLocationV1 = buildSessionWorkspaceLocationFromEnvironment({
        machineId: opts.machineId,
        agentPath: sessionPath,
    });
    const nativeAgentEnvironmentV1 = readSessionNativeEnvironment(opts.nativeAgentEnvironment);
    const metadataBase: Metadata = {
        ...(nativeAgentEnvironmentV1 ? { nativeAgentEnvironmentV1 } : {}),
        path: sessionPath,
        host: os.hostname(),
        version: packageJson.version,
        os: os.platform(),
        ...(opts.terminalRuntime ? { terminal: buildTerminalMetadataFromRuntimeFlags(opts.terminalRuntime) } : {}),
        ...(profileIdEnv !== undefined ? { profileId } : {}),
        machineId: opts.machineId,
        sessionWorkspaceLocationV1,
        homeDir: os.homedir(),
        happyHomeDir: configuration.happyHomeDir,
        happyLibDir: projectPath(),
        happyToolsDir: resolve(projectPath(), 'tools', 'unpacked'),
        startedFromDaemon: opts.startedBy === 'daemon',
        hostPid: process.pid,
        hostProcessInstanceFingerprint: readProcessInstanceFingerprintSync(process.pid) ?? undefined,
        sessionLogPath: logger.getLogPath(),
        startedBy: opts.startedBy || 'terminal',
        lifecycleState: 'running',
        lifecycleStateSince: Date.now(),
        flavor: opts.flavor,
        ...(opts.permissionMode && { permissionMode: opts.permissionMode }),
        ...(typeof opts.permissionModeUpdatedAt === 'number' && { permissionModeUpdatedAt: opts.permissionModeUpdatedAt }),
        ...(readNonBlankSessionControlIdentifier(opts.agentModeId)
            ? (() => {
                  const override = buildAcpSessionModeOverrideV1({
                      updatedAt: typeof opts.agentModeUpdatedAt === 'number' ? opts.agentModeUpdatedAt : Date.now(),
                      modeId: opts.agentModeId!,
                  });
                  return {
                      [SESSION_MODE_OVERRIDE_KEY]: override,
                      [LEGACY_ACP_SESSION_MODE_OVERRIDE_KEY]: override,
                  };
              })()
            : {}),
        ...(readNonBlankSessionControlIdentifier(opts.modelId)
            ? {
                  modelOverrideV1: buildModelOverrideV1({
                      updatedAt: typeof opts.modelUpdatedAt === 'number' ? opts.modelUpdatedAt : Date.now(),
                      modelId: opts.modelId!,
                  }),
              }
            : {}),
        ...(typeof opts.acpProviderId === 'string' && opts.acpProviderId.trim().length > 0
            ? {
                  acpTransportV1: {
                      v: 1 as const,
                      provider: opts.acpProviderId.trim(),
                  },
              }
            : {}),
        ...(mcpSelection ? { mcpSelectionV1: mcpSelection } : {}),
        ...(connectedServices ? { connectedServices } : {}),
        ...(connectedServicesUpdatedAt !== null ? { connectedServicesUpdatedAt } : {}),
        ...(connectedServiceMaterializationIdentityV1
            ? { connectedServiceMaterializationIdentityV1 }
            : {}),
        ...(connectedServiceBrokerSelectionIdentityV1
            ? { connectedServiceBrokerSelectionIdentityV1 }
            : {}),
        ...(agyAccountAssignmentV1 ? { agyAccountAssignmentV1 } : {}),
        ...(terminalAccountAssignmentV1 ? { terminalAccountAssignmentV1 } : {}),
        ...(initialAuditDiscussionMode
            ? {
                  [SESSION_AUDIT_DISCUSSION_MODE_METADATA_KEY]: {
                      v: 1 as const,
                      mode: initialAuditDiscussionMode,
                      updatedAt: Date.now(),
                  },
              }
            : {}),
    };

    const metadata = applySessionConfigOptionOverridesToMetadata(metadataBase, sessionConfigOptionOverrides);

    return { state, metadata };
}
