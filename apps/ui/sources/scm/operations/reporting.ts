import type {
    ScmProjectOperationKind,
    ScmProjectOperationLogEntry,
    ScmProjectOperationStatus,
} from '@/sync/runtime/orchestration/projectManager';

interface ScmOperationState {
    appendSessionProjectScmOperation: (
        sessionId: string,
        entry: Omit<ScmProjectOperationLogEntry, 'id' | 'sessionId'>,
    ) => void;
}

export function reportSessionScmOperation(input: {
    state: ScmOperationState;
    sessionId: string;
    operation: ScmProjectOperationKind;
    status: ScmProjectOperationStatus;
    path?: string;
    detail?: string;
    now?: number;
}) {
    input.state.appendSessionProjectScmOperation(input.sessionId, {
        operation: input.operation,
        status: input.status,
        timestamp: input.now ?? Date.now(),
        ...(input.path ? { path: input.path } : {}),
        ...(input.detail ? { detail: input.detail } : {}),
    });
}
