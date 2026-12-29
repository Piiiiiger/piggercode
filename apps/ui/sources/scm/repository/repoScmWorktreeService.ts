import {
    SCM_OPERATION_ERROR_CODES,
    type ScmWorktreeCreateResponse,
    type ScmWorktreePruneResponse,
    type ScmWorktreeRemoveResponse,
} from '@piggercode/protocol';

import { machineScmWorktreeCreate, machineScmWorktreePrune, machineScmWorktreeRemove } from '@/sync/ops/scm/machineScm';
import { generateWorktreeName } from '@/utils/worktree/generateWorktreeName';
import { resolveRepoScmMachinePathRequest } from './resolveRepoScmMachinePathRequest';
import { t } from '@/text';

export class RepoScmWorktreeService {
    async createWorktreeForMachinePath(input: Readonly<{
        machineId: string;
        path: string;
        displayName?: string | null;
        baseRef?: string | null;
        branchMode?: 'new' | 'existing';
    }>): Promise<ScmWorktreeCreateResponse> {
        const request = resolveRepoScmMachinePathRequest({ machineId: input.machineId, path: input.path });
        if (!request) {
            return {
                success: false,
                worktreePath: '',
                branchName: '',
                error: t('files.branchMenu.worktrees.createFailed'),
                errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
            };
        }

        return await machineScmWorktreeCreate(request.machineId, {
            cwd: request.resolvedPath,
            displayName: input.displayName?.trim() || generateWorktreeName(),
            baseRef: input.baseRef?.trim() || undefined,
            branchMode: input.branchMode ?? 'new',
        });
    }

    async removeWorktreeForMachinePath(input: Readonly<{
        machineId: string;
        path: string;
        worktreePath: string;
    }>): Promise<ScmWorktreeRemoveResponse> {
        const request = resolveRepoScmMachinePathRequest({ machineId: input.machineId, path: input.path });
        if (!request) {
            return {
                success: false,
                stdout: '',
                stderr: '',
                errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
            };
        }

        return await machineScmWorktreeRemove(request.machineId, {
            cwd: request.resolvedPath,
            worktreePath: input.worktreePath,
        });
    }

    async pruneWorktreesForMachinePath(input: Readonly<{
        machineId: string;
        path: string;
    }>): Promise<ScmWorktreePruneResponse> {
        const request = resolveRepoScmMachinePathRequest({ machineId: input.machineId, path: input.path });
        if (!request) {
            return {
                success: false,
                stdout: '',
                stderr: '',
                errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
            };
        }

        return await machineScmWorktreePrune(request.machineId, {
            cwd: request.resolvedPath,
        });
    }
}

export const repoScmWorktreeService = new RepoScmWorktreeService();
