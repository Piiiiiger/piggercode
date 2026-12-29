import {
    AcpConfigOptionOverridesV1Schema,
    buildBackendTargetKey,
    isBuiltInAgentTarget,
    type BackendTargetRefV1,
} from '@piggercode/protocol';

import { DEFAULT_AGENT_ID, isAgentId } from '@/agents/catalog/catalog';
import {
    sanitizeNewSessionAutomationDraft,
} from '@/sync/domains/automations/automationDraft';
import { isModelMode, isPermissionMode } from '@/sync/domains/permissions/permissionTypes';
import {
    normalizeCodexBackendMode,
    normalizeOptionalNumber,
    normalizeSessionAuthoringConnectedServices,
    normalizeOptionalString,
    normalizeRequiredString,
    resolveCanonicalCodexBackendMode,
} from '@/sync/domains/sessionAuthoring/sessionAuthoringNormalization';
import type { NewSessionData } from '@/utils/sessions/tempDataStore';
import type { NewSessionDraft } from '@/sync/domains/state/persistence';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { SpawnSessionOptions } from '@/sync/domains/session/spawn/spawnSessionPayload';
import { readNonBlankSessionControlIdentifier } from '@/sync/domains/sessionControl/opaqueIdentifiers';

import type { SessionAuthoringDraft } from './sessionAuthoringDraft';

type ExistingSessionAuthoringSnapshotSession = Pick<
    Session,
    'id' | 'encryptionMode' | 'metadata' | 'permissionMode' | 'permissionModeUpdatedAt' | 'modelMode' | 'modelModeUpdatedAt'
>;

export type { ExistingSessionAuthoringSnapshotSession };

function normalizeSessionConfigOptionOverrides(value: unknown): SessionAuthoringDraft['sessionConfigOptionOverrides'] {
    const parsed = AcpConfigOptionOverridesV1Schema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

function normalizeAutomationDraft(value: unknown): SessionAuthoringDraft['automation'] {
    const draft = sanitizeNewSessionAutomationDraft(value);
    return draft.enabled ? draft : null;
}

function resolveDraftBackendTarget(draft: Pick<SessionAuthoringDraft, 'backendTarget' | 'agentId'>): BackendTargetRefV1 | null {
    if (draft.backendTarget) {
        return draft.backendTarget;
    }
    return normalizeOptionalString(draft.agentId)
        ? { kind: 'builtInAgent', agentId: draft.agentId!.trim() } satisfies BackendTargetRefV1
        : null;
}

function resolveNewSessionDraftAgentId(params: Readonly<{
    agentId?: unknown;
    backendTarget?: BackendTargetRefV1 | null;
}>): string | null {
    if (typeof params.agentId === 'string' && isAgentId(params.agentId)) {
        return params.agentId;
    }
    if (params.backendTarget && isBuiltInAgentTarget(params.backendTarget) && isAgentId(params.backendTarget.agentId)) {
        return params.backendTarget.agentId;
    }
    return null;
}

function resolveConnectedServicesFromAgentOptionState(params: Readonly<{
    backendTarget: BackendTargetRefV1 | null;
    agentOptionStateByAgentId?: Record<string, Record<string, unknown>> | null;
}>): unknown {
    if (!params.backendTarget || !params.agentOptionStateByAgentId) {
        return null;
    }
    const targetKey = buildBackendTargetKey(params.backendTarget);
    const targetOptions = params.agentOptionStateByAgentId[targetKey];
    if (!targetOptions || typeof targetOptions !== 'object' || Array.isArray(targetOptions)) {
        return null;
    }
    return Object.prototype.hasOwnProperty.call(targetOptions, 'connectedServices')
        ? (targetOptions as Record<string, unknown>).connectedServices ?? null
        : null;
}

type NewSessionAuthoringDraftParams = Omit<
    SessionAuthoringDraft,
    'targetType' | 'transcriptStorage' | 'existingSessionId' | 'sessionEncryptionMode' | 'sessionEncryptionKeyBase64' | 'sessionEncryptionVariant' | 'experimentalCodexAcp' | 'connectedServicesUpdatedAt'
> & Readonly<{
    connectedServicesUpdatedAt?: SessionAuthoringDraft['connectedServicesUpdatedAt'];
    experimentalCodexAcp?: boolean | null;
}>;

type InternalNewSessionAuthoringDraftParams = Omit<NewSessionAuthoringDraftParams, 'displayText'> & Readonly<{
    displayText?: string | null;
}>;

function buildNewSessionAuthoringDraftInternal(
    params: InternalNewSessionAuthoringDraftParams,
    options: Readonly<{
        normalizePromptText: boolean;
        defaultMissingDisplayTextToPrompt: boolean;
    }>,
): SessionAuthoringDraft {
    const codexBackendMode = resolveCanonicalCodexBackendMode({
        codexBackendMode: params.codexBackendMode,
        experimentalCodexAcp: params.experimentalCodexAcp,
    });
    const displayTextSource = params.displayText ?? (options.defaultMissingDisplayTextToPrompt ? params.prompt : '');

    return {
        targetType: 'new_session',
        directory: normalizeRequiredString(params.directory),
        checkoutCreationDraft: params.checkoutCreationDraft,
        prompt: options.normalizePromptText ? params.prompt.trim() : params.prompt,
        displayText: options.normalizePromptText ? displayTextSource.trim() : displayTextSource,
        agentId: normalizeOptionalString(params.agentId),
        backendTarget: params.backendTarget ?? null,
        transcriptStorage: null,
        profileId: params.profileId === '' ? '' : normalizeOptionalString(params.profileId),
        environmentVariables: params.environmentVariables ?? null,
        resumeSessionId: normalizeOptionalString(params.resumeSessionId),
        permissionMode: normalizeOptionalString(params.permissionMode),
        permissionModeUpdatedAt: normalizeOptionalNumber(params.permissionModeUpdatedAt),
        modelId: normalizeOptionalString(params.modelId),
        modelUpdatedAt: normalizeOptionalNumber(params.modelUpdatedAt),
        mcpSelection: params.mcpSelection ?? null,
        connectedServices: params.connectedServices,
        connectedServicesUpdatedAt: normalizeOptionalNumber(params.connectedServicesUpdatedAt),
        terminal: params.terminal ?? null,
        experimentalCodexAcp: null,
        codexBackendMode,
        acpSessionModeId: normalizeOptionalString(params.acpSessionModeId),
        sessionConfigOptionOverrides: normalizeSessionConfigOptionOverrides(params.sessionConfigOptionOverrides),
        existingSessionId: null,
        sessionEncryptionMode: null,
        sessionEncryptionKeyBase64: null,
        sessionEncryptionVariant: null,
        automation: normalizeAutomationDraft(params.automation),
    };
}

export function buildNewSessionAuthoringDraft(params: NewSessionAuthoringDraftParams): SessionAuthoringDraft {
    return buildNewSessionAuthoringDraftInternal(params, {
        normalizePromptText: true,
        defaultMissingDisplayTextToPrompt: true,
    });
}

type ResolvedNewSessionAuthoringDraftInputs = Readonly<{
    directory: string;
    checkoutCreationDraft?: SessionAuthoringDraft['checkoutCreationDraft'];
    prompt: string;
    displayText?: string | null;
    agentId?: SessionAuthoringDraft['agentId'];
    backendTarget?: SessionAuthoringDraft['backendTarget'];
    profileId?: SessionAuthoringDraft['profileId'];
    environmentVariables?: SessionAuthoringDraft['environmentVariables'];
    resumeSessionId?: SessionAuthoringDraft['resumeSessionId'];
    permissionMode?: SessionAuthoringDraft['permissionMode'];
    permissionModeUpdatedAt?: SessionAuthoringDraft['permissionModeUpdatedAt'];
    modelId?: SessionAuthoringDraft['modelId'];
    modelUpdatedAt?: SessionAuthoringDraft['modelUpdatedAt'];
    mcpSelection?: SessionAuthoringDraft['mcpSelection'];
    connectedServices: SessionAuthoringDraft['connectedServices'];
    connectedServicesUpdatedAt?: SessionAuthoringDraft['connectedServicesUpdatedAt'];
    terminal?: SessionAuthoringDraft['terminal'];
    experimentalCodexAcp?: boolean | null;
    codexBackendMode?: SessionAuthoringDraft['codexBackendMode'];
    acpSessionModeId?: SessionAuthoringDraft['acpSessionModeId'];
    sessionConfigOptionOverrides?: SessionAuthoringDraft['sessionConfigOptionOverrides'];
    automation?: SessionAuthoringDraft['automation'];
}>;

export function buildNewSessionAuthoringDraftFromResolvedInputs(
    params: ResolvedNewSessionAuthoringDraftInputs,
): SessionAuthoringDraft {
    return buildNewSessionAuthoringDraftInternal({
        directory: params.directory,
        checkoutCreationDraft: params.checkoutCreationDraft ?? null,
        prompt: params.prompt,
        displayText: params.displayText ?? params.prompt,
        agentId: params.agentId ?? null,
        backendTarget: params.backendTarget ?? null,
        profileId: params.profileId ?? null,
        environmentVariables: params.environmentVariables ?? null,
        resumeSessionId: params.resumeSessionId ?? null,
        permissionMode: params.permissionMode ?? null,
        permissionModeUpdatedAt: params.permissionModeUpdatedAt ?? null,
        modelId: params.modelId ?? null,
        modelUpdatedAt: params.modelUpdatedAt ?? null,
        mcpSelection: params.mcpSelection ?? null,
        connectedServices: params.connectedServices,
        connectedServicesUpdatedAt: params.connectedServicesUpdatedAt ?? null,
        terminal: params.terminal ?? null,
        experimentalCodexAcp: params.experimentalCodexAcp ?? null,
        codexBackendMode: params.codexBackendMode ?? null,
        acpSessionModeId: params.acpSessionModeId ?? null,
        sessionConfigOptionOverrides: params.sessionConfigOptionOverrides ?? null,
        automation: params.automation ?? null,
    }, {
        normalizePromptText: true,
        defaultMissingDisplayTextToPrompt: true,
    });
}

export function buildLiveNewSessionAuthoringDraftFromResolvedInputs(
    params: ResolvedNewSessionAuthoringDraftInputs,
): SessionAuthoringDraft {
    return buildNewSessionAuthoringDraftInternal({
        directory: params.directory,
        checkoutCreationDraft: params.checkoutCreationDraft ?? null,
        prompt: params.prompt,
        displayText: params.displayText,
        agentId: params.agentId ?? null,
        backendTarget: params.backendTarget ?? null,
        profileId: params.profileId ?? null,
        environmentVariables: params.environmentVariables ?? null,
        resumeSessionId: params.resumeSessionId ?? null,
        permissionMode: params.permissionMode ?? null,
        permissionModeUpdatedAt: params.permissionModeUpdatedAt ?? null,
        modelId: params.modelId ?? null,
        modelUpdatedAt: params.modelUpdatedAt ?? null,
        mcpSelection: params.mcpSelection ?? null,
        connectedServices: params.connectedServices,
        connectedServicesUpdatedAt: params.connectedServicesUpdatedAt ?? null,
        terminal: params.terminal ?? null,
        experimentalCodexAcp: params.experimentalCodexAcp ?? null,
        codexBackendMode: params.codexBackendMode ?? null,
        acpSessionModeId: params.acpSessionModeId ?? null,
        sessionConfigOptionOverrides: params.sessionConfigOptionOverrides ?? null,
        automation: params.automation ?? null,
    }, {
        normalizePromptText: false,
        defaultMissingDisplayTextToPrompt: false,
    });
}

type NewSessionAuthoringDraftSource =
    | Readonly<{ kind: 'tempData'; source: NewSessionData }>
    | Readonly<{ kind: 'persistedDraft'; source: NewSessionDraft }>;

function resolveNewSessionSourceDirectory(source: NewSessionAuthoringDraftSource): string | null | undefined {
    return source.kind === 'tempData'
        ? source.source.directory ?? source.source.path
        : source.source.selectedPath;
}

function resolveNewSessionSourcePrompt(source: NewSessionAuthoringDraftSource): string | null | undefined {
    return source.kind === 'tempData'
        ? source.source.prompt
        : source.source.input;
}

function resolveNewSessionSourceProfileId(source: NewSessionAuthoringDraftSource): string | null | undefined {
    return source.kind === 'tempData'
        ? source.source.selectedProfileId
        : source.source.selectedProfileId;
}

function resolveNewSessionSourceModelId(source: NewSessionAuthoringDraftSource): string | null {
    const rawModelMode = source.source.modelMode;
    if (!isModelMode(rawModelMode)) {
        return null;
    }
    return rawModelMode !== 'default' ? rawModelMode : null;
}

function buildNewSessionAuthoringDraftFromSource(source: NewSessionAuthoringDraftSource): SessionAuthoringDraft {
    const backendTarget = source.source.backendTarget ?? null;
    const agentId = resolveNewSessionDraftAgentId({
        agentId: source.source.agentType,
        backendTarget,
    });

    return buildNewSessionAuthoringDraft({
        directory: resolveNewSessionSourceDirectory(source) ?? '',
        checkoutCreationDraft: source.source.checkoutCreationDraft ?? null,
        prompt: resolveNewSessionSourcePrompt(source) ?? '',
        displayText: resolveNewSessionSourcePrompt(source) ?? '',
        agentId,
        backendTarget,
        profileId: resolveNewSessionSourceProfileId(source) ?? null,
        environmentVariables: null,
        resumeSessionId: source.source.resumeSessionId ?? null,
        permissionMode: source.source.permissionMode ?? null,
        permissionModeUpdatedAt: null,
        modelId: resolveNewSessionSourceModelId(source),
        modelUpdatedAt: null,
        mcpSelection: source.source.mcpSelection ?? null,
        connectedServices: normalizeSessionAuthoringConnectedServices(resolveConnectedServicesFromAgentOptionState({
            backendTarget,
            agentOptionStateByAgentId: source.source.agentNewSessionOptionStateByAgentId ?? null,
        })),
        terminal: null,
        experimentalCodexAcp: null,
        codexBackendMode: normalizeCodexBackendMode(source.source.codexBackendMode),
        acpSessionModeId: source.source.acpSessionModeId ?? null,
        sessionConfigOptionOverrides: source.source.sessionConfigOptionOverrides ?? null,
        automation: source.source.automationDraft ?? null,
    });
}

export function buildNewSessionAuthoringDraftFromTempData(data: NewSessionData): SessionAuthoringDraft {
    return buildNewSessionAuthoringDraftFromSource({
        kind: 'tempData',
        source: data,
    });
}

export function buildNewSessionAuthoringDraftFromPersistedDraft(draft: NewSessionDraft): SessionAuthoringDraft {
    return buildNewSessionAuthoringDraftFromSource({
        kind: 'persistedDraft',
        source: draft,
    });
}

export function buildSpawnSessionOptionsFromAuthoringDraft(params: Readonly<{
    draft: SessionAuthoringDraft;
    machineId: string;
    serverId?: string | null;
    approvedNewDirectoryCreation?: boolean;
    agentModeUpdatedAt?: number | null;
}>): SpawnSessionOptions {
    const backendTarget = resolveDraftBackendTarget(params.draft);
    const codexBackendMode = resolveCanonicalCodexBackendMode({
        codexBackendMode: params.draft.codexBackendMode,
        experimentalCodexAcp: params.draft.experimentalCodexAcp,
    });
    if (!backendTarget) {
        throw new Error('Session authoring draft requires backendTarget to spawn a session');
    }

    const normalizedProfileId = typeof params.draft.profileId === 'string'
        ? params.draft.profileId.trim()
        : '';

    return {
        machineId: params.machineId,
        ...(typeof params.serverId === 'string' || params.serverId === null ? { serverId: params.serverId } : {}),
        directory: normalizeRequiredString(params.draft.directory),
        ...(typeof params.approvedNewDirectoryCreation === 'boolean'
            ? { approvedNewDirectoryCreation: params.approvedNewDirectoryCreation }
            : {}),
        backendTarget,
        ...(normalizedProfileId.length > 0 ? { profileId: normalizedProfileId } : {}),
        ...(params.draft.environmentVariables ? { environmentVariables: params.draft.environmentVariables } : {}),
        ...(normalizeOptionalString(params.draft.resumeSessionId) ? { resume: params.draft.resumeSessionId!.trim() } : {}),
        ...(normalizeOptionalString(params.draft.permissionMode) ? { permissionMode: params.draft.permissionMode!.trim() as SpawnSessionOptions['permissionMode'] } : {}),
        ...(typeof params.draft.permissionModeUpdatedAt === 'number'
            ? { permissionModeUpdatedAt: params.draft.permissionModeUpdatedAt }
            : {}),
        ...(readNonBlankSessionControlIdentifier(params.draft.acpSessionModeId)
            ? {
                agentModeId: params.draft.acpSessionModeId!,
                ...(typeof params.agentModeUpdatedAt === 'number' && Number.isFinite(params.agentModeUpdatedAt)
                    ? { agentModeUpdatedAt: params.agentModeUpdatedAt }
                    : {}),
            }
            : {}),
        ...(readNonBlankSessionControlIdentifier(params.draft.modelId) ? { modelId: params.draft.modelId! } : {}),
        ...(typeof params.draft.modelUpdatedAt === 'number' ? { modelUpdatedAt: params.draft.modelUpdatedAt } : {}),
        ...(params.draft.sessionConfigOptionOverrides ? { sessionConfigOptionOverrides: params.draft.sessionConfigOptionOverrides } : {}),
        ...(codexBackendMode ? { codexBackendMode, experimentalCodexAcp: codexBackendMode === 'acp' } : {}),
        ...(params.draft.terminal ? { terminal: params.draft.terminal as SpawnSessionOptions['terminal'] } : {}),
        ...(params.draft.connectedServices !== undefined && params.draft.connectedServices !== null
            ? { connectedServices: params.draft.connectedServices }
            : {}),
        ...(typeof params.draft.connectedServicesUpdatedAt === 'number'
            ? { connectedServicesUpdatedAt: params.draft.connectedServicesUpdatedAt }
            : {}),
        ...(params.draft.mcpSelection ? { mcpSelection: params.draft.mcpSelection } : {}),
    };
}

export function buildNewSessionTempDataFromAuthoringDraft(params: Readonly<{
    draft: SessionAuthoringDraft;
    machineId: string | null;
}>): NewSessionData {
    const codexBackendMode = resolveCanonicalCodexBackendMode({
        codexBackendMode: params.draft.codexBackendMode,
        experimentalCodexAcp: params.draft.experimentalCodexAcp,
    });
    const normalizedAgentId = isAgentId(params.draft.agentId) ? params.draft.agentId : null;
    const backendTarget = params.draft.backendTarget
        ?? (normalizedAgentId
            ? { kind: 'builtInAgent', agentId: normalizedAgentId } satisfies BackendTargetRefV1
            : null);
    const targetKey = backendTarget ? buildBackendTargetKey(backendTarget) : null;
    const agentOptionStateByAgentId = targetKey && (
        params.draft.connectedServices != null
    )
        ? {
            [targetKey]: {
                connectedServices: params.draft.connectedServices,
            },
        }
        : undefined;

    return {
        prompt: params.draft.displayText || params.draft.prompt,
        machineId: params.machineId ?? undefined,
        directory: params.draft.directory,
        checkoutCreationDraft: params.draft.checkoutCreationDraft,
        agentType: normalizedAgentId
            ?? (backendTarget && isBuiltInAgentTarget(backendTarget) && isAgentId(backendTarget.agentId)
                ? backendTarget.agentId
                : undefined),
        backendTarget: backendTarget ?? undefined,
        selectedProfileId: params.draft.profileId,
        permissionMode: isPermissionMode(params.draft.permissionMode) ? params.draft.permissionMode : undefined,
        modelMode: params.draft.modelId ?? undefined,
        acpSessionModeId: params.draft.acpSessionModeId ?? null,
        sessionConfigOptionOverrides: params.draft.sessionConfigOptionOverrides ?? null,
        codexBackendMode,
        mcpSelection: params.draft.mcpSelection,
        ...(params.draft.automation ? { automationDraft: params.draft.automation } : {}),
        agentNewSessionOptionStateByAgentId: agentOptionStateByAgentId,
        resumeSessionId: params.draft.resumeSessionId ?? undefined,
    };
}

export function buildPersistedNewSessionDraftFromAuthoringDraft(params: Readonly<{
    draft: SessionAuthoringDraft;
    checkoutSelectionExplicit?: boolean;
    machineId: string | null;
    entryIntent?: NewSessionDraft['entryIntent'];
    selectedSecretId: string | null;
    selectedSecretIdByProfileIdByEnvVarName: NewSessionDraft['selectedSecretIdByProfileIdByEnvVarName'];
    sessionOnlySecretValueEncByProfileIdByEnvVarName: NewSessionDraft['sessionOnlySecretValueEncByProfileIdByEnvVarName'];
    agentNewSessionOptionStateByAgentId: NewSessionDraft['agentNewSessionOptionStateByAgentId'];
    targetServerId?: NewSessionDraft['targetServerId'];
    updatedAt: number;
}>): NewSessionDraft {
    const normalizedAgentId = isAgentId(params.draft.agentId) ? params.draft.agentId : null;
    const builtInBackendAgentId = params.draft.backendTarget && isBuiltInAgentTarget(params.draft.backendTarget) && isAgentId(params.draft.backendTarget.agentId)
        ? params.draft.backendTarget.agentId
        : null;
    const agentType = normalizedAgentId ?? builtInBackendAgentId ?? DEFAULT_AGENT_ID;
    const codexBackendMode = resolveCanonicalCodexBackendMode({
        codexBackendMode: params.draft.codexBackendMode,
        experimentalCodexAcp: params.draft.experimentalCodexAcp,
    });
    const targetServerId = normalizeOptionalString(params.targetServerId);

    return {
        input: (params.draft.displayText || params.draft.prompt).trim(),
        selectedMachineId: params.machineId,
        selectedPath: params.draft.directory,
        ...(targetServerId ? { targetServerId } : {}),
        ...(params.entryIntent ? { entryIntent: params.entryIntent } : {}),
        ...(params.draft.checkoutCreationDraft || params.checkoutSelectionExplicit
            ? { checkoutCreationDraft: params.draft.checkoutCreationDraft }
            : {}),
        selectedProfileId: params.draft.profileId ?? null,
        selectedSecretId: params.selectedSecretId,
        ...(params.selectedSecretIdByProfileIdByEnvVarName ? {
            selectedSecretIdByProfileIdByEnvVarName: params.selectedSecretIdByProfileIdByEnvVarName,
        } : {}),
        ...(params.sessionOnlySecretValueEncByProfileIdByEnvVarName ? {
            sessionOnlySecretValueEncByProfileIdByEnvVarName: params.sessionOnlySecretValueEncByProfileIdByEnvVarName,
        } : {}),
        agentType,
        ...(params.draft.backendTarget ? { backendTarget: params.draft.backendTarget } : {}),
        permissionMode: isPermissionMode(params.draft.permissionMode) ? params.draft.permissionMode : 'default',
        modelMode: isModelMode(params.draft.modelId) ? params.draft.modelId : 'default',
        acpSessionModeId: normalizeOptionalString(params.draft.acpSessionModeId),
        ...(params.draft.sessionConfigOptionOverrides ? { sessionConfigOptionOverrides: params.draft.sessionConfigOptionOverrides } : {}),
        ...(codexBackendMode ? { codexBackendMode } : {}),
        ...(params.draft.mcpSelection ? { mcpSelection: params.draft.mcpSelection } : {}),
        ...(normalizeOptionalString(params.draft.resumeSessionId) ? { resumeSessionId: normalizeOptionalString(params.draft.resumeSessionId)! } : {}),
        ...(params.agentNewSessionOptionStateByAgentId ? {
            agentNewSessionOptionStateByAgentId: params.agentNewSessionOptionStateByAgentId,
        } : {}),
        ...(params.draft.automation ? { automationDraft: params.draft.automation } : {}),
        updatedAt: params.updatedAt,
    };
}
