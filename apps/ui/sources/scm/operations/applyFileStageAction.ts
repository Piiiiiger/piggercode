import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import {
    sessionScmChangeExclude,
    sessionScmChangeInclude,
} from '@/sync/ops';
import { storage } from '@/sync/domains/state/storage';
import { Modal } from '@/modal';
import { t } from '@/text';
import { scmStatusSync } from '@/scm/scmStatusSync';
import { evaluateScmOperationPreflight } from '@/scm/core/operationPolicy';
import { isAtomicCommitStrategy, type ScmCommitStrategy } from '@/scm/settings/commitStrategy';
import { getScmUserFacingError } from '@/scm/operations/userFacingErrors';
import { withSessionProjectScmOperationLock } from '@/scm/operations/withOperationLock';
import { reportSessionScmOperation } from '@/scm/operations/reporting';
import { tryShowDaemonUnavailableAlertForScmOperationFailure } from '@/scm/operations/scmDaemonUnavailableAlert';

export async function applyFileStageAction(input: Readonly<{
    sessionId: string;
    sessionPath: string | null;
    filePath: string;
    snapshot: ScmWorkingSnapshot | null;
    scmWriteEnabled: boolean;
    commitStrategy: ScmCommitStrategy;
    stage: boolean;
    refreshAll?: () => Promise<void>;
    shouldContinue?: () => boolean;
}>): Promise<void> {
    const {
        sessionId,
        sessionPath,
        filePath,
        snapshot,
        scmWriteEnabled,
        commitStrategy,
        stage,
        refreshAll,
    } = input;

    if (isAtomicCommitStrategy(commitStrategy)) {
        if (!stage) {
            storage.getState().unmarkSessionProjectScmCommitSelectionPaths(sessionId, [filePath]);
            storage.getState().removeSessionProjectScmCommitSelectionPatch(sessionId, filePath);
            reportSessionScmOperation({
                state: storage.getState(),
                sessionId,
                operation: 'unstage',
                status: 'success',
                path: filePath,
                detail: t('files.sourceControlOperationsLog.details.fileRemoved', { path: filePath }),
            });
            return;
        }

        storage.getState().markSessionProjectScmCommitSelectionPaths(sessionId, [filePath]);
        storage.getState().removeSessionProjectScmCommitSelectionPatch(sessionId, filePath);
        reportSessionScmOperation({
            state: storage.getState(),
            sessionId,
            operation: 'stage',
            status: 'success',
            path: filePath,
            detail: t('files.sourceControlOperationsLog.details.fileSelected', { path: filePath }),
        });
        return;
    }

    const preflight = evaluateScmOperationPreflight({
        intent: stage ? 'stage' : 'unstage',
        scmWriteEnabled,
        sessionPath,
        snapshot,
        commitStrategy,
    });
    if (!preflight.allowed) {
        Modal.alert(t('common.error'), preflight.message);
        return;
    }

    const lockResult = await withSessionProjectScmOperationLock({
        state: storage.getState(),
        sessionId,
        operation: stage ? 'stage' : 'unstage',
        run: async () => {
            const response = stage
                ? await sessionScmChangeInclude(sessionId, { paths: [filePath] })
                : await sessionScmChangeExclude(sessionId, { paths: [filePath] });

            if (!response.success) {
                const shownDaemonUnavailable = tryShowDaemonUnavailableAlertForScmOperationFailure({
                    errorCode: response.errorCode,
                    onRetry: () => {
                        void applyFileStageAction(input);
                    },
                    shouldContinue: input.shouldContinue ?? null,
                });
                if (shownDaemonUnavailable) return;

                const errorMessage = getScmUserFacingError(
                    response,
                    t(stage ? 'sourceControl.failures.stage' : 'sourceControl.failures.unstage'),
                );
                reportSessionScmOperation({
                    state: storage.getState(),
                    sessionId,
                    operation: stage ? 'stage' : 'unstage',
                    status: 'failed',
                    path: filePath,
                    detail: errorMessage,
                });
                Modal.alert(t('common.error'), errorMessage);
                return;
            }

            reportSessionScmOperation({
                state: storage.getState(),
                sessionId,
                operation: stage ? 'stage' : 'unstage',
                status: 'success',
                path: filePath,
                detail: filePath,
            });
            await scmStatusSync.invalidateFromMutationAndAwait(sessionId);
            if (refreshAll) {
                await refreshAll();
            }
        },
    });

    if (!lockResult.started) {
        Modal.alert(t('common.error'), lockResult.message);
    }
}
