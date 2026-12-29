import type {
    BackendTargetRefV1,
    SessionAuthoringCodexBackendMode,
    SessionAuthoringValueV1,
} from '@piggercode/protocol';

export type SessionAuthoringSnapshot = Readonly<{
    directory: string;
    agentId: string | null;
    backendTarget: BackendTargetRefV1 | null;
    profileId: SessionAuthoringValueV1['profileId'];
    permissionMode: SessionAuthoringValueV1['permissionMode'];
    permissionModeUpdatedAt: SessionAuthoringValueV1['permissionModeUpdatedAt'];
    agentModeId: string | null;
    agentModeUpdatedAt: number | null;
    modelId: SessionAuthoringValueV1['modelId'];
    modelUpdatedAt: SessionAuthoringValueV1['modelUpdatedAt'];
    mcpSelection: SessionAuthoringValueV1['mcpSelection'];
    connectedServices: SessionAuthoringValueV1['connectedServices'];
    connectedServicesUpdatedAt: SessionAuthoringValueV1['connectedServicesUpdatedAt'];
    codexBackendMode: SessionAuthoringCodexBackendMode | null;
    existingSessionId: string;
    sessionEncryptionMode: SessionAuthoringValueV1['sessionEncryptionMode'];
    sessionEncryptionKeyBase64: SessionAuthoringValueV1['sessionEncryptionKeyBase64'];
    sessionEncryptionVariant: SessionAuthoringValueV1['sessionEncryptionVariant'];
}>;
