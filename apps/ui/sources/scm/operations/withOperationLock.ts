import type {
    BeginScmProjectOperationResult,
    ScmProjectOperationKind,
} from '@/sync/runtime/orchestration/projectManager';
import { t } from '@/text';

type ScmOperationLockState = {
    beginSessionProjectScmOperation: (
        sessionId: string,
        operation: ScmProjectOperationKind,
    ) => BeginScmProjectOperationResult;
    finishSessionProjectScmOperation: (sessionId: string, operationId: string) => boolean;
};

export type WithSessionProjectScmOperationResult<T> =
    | { started: false; message: string }
    | { started: true; value: T };

export async function withSessionProjectScmOperationLock<T>(input: {
    state: ScmOperationLockState;
    sessionId: string;
    operation: ScmProjectOperationKind;
    run: () => Promise<T>;
}): Promise<WithSessionProjectScmOperationResult<T>> {
    const start = input.state.beginSessionProjectScmOperation(input.sessionId, input.operation);
    if (!start.started) {
        return {
            started: false,
            message: toBlockedMessage(start),
        };
    }

    const operationId = start.operation.id;
    try {
        const value = await input.run();
        return { started: true, value };
    } finally {
        input.state.finishSessionProjectScmOperation(input.sessionId, operationId);
    }
}

function toBlockedMessage(start: Extract<BeginScmProjectOperationResult, { started: false }>): string {
    if (start.reason === 'missing_project') {
        return t('sourceControl.errors.projectUnavailable');
    }
    return start.inFlight
        ? t('sourceControl.errors.operationRunning', { operation: t(`sourceControl.operations.${start.inFlight.operation}`) })
        : t('sourceControl.errors.busy');
}
