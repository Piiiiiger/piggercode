export function buildNewSessionLaunchRouteParams(params: Readonly<{
    draftId: string;
    directory?: string | null;
    machineId?: string | null;
    targetServerId?: string | null;
    worktree?: string | null;
    /**
     * Session folder ('New session in folder'). The created session is filed into this folder
     * when it actually launches in the folder's workspace scope.
     */
    targetFolderId?: string | null;
    targetFolderMachineId?: string | null;
    targetFolderRootPath?: string | null;
    targetFolderServerId?: string | null;
}>): Readonly<{
    draftId: string;
    directory?: string;
    machineId?: string;
    spawnServerId?: string;
    worktree?: string;
    targetFolderId?: string;
    targetFolderMachineId?: string;
    targetFolderRootPath?: string;
    targetFolderServerId?: string;
}> {
    return {
        draftId: params.draftId,
        ...(params.machineId ? { machineId: params.machineId } : {}),
        ...(params.directory ? { directory: params.directory } : {}),
        ...(params.worktree ? { worktree: params.worktree } : {}),
        ...(params.targetServerId ? { spawnServerId: params.targetServerId } : {}),
        ...(params.targetFolderId ? { targetFolderId: params.targetFolderId } : {}),
        ...(params.targetFolderMachineId ? { targetFolderMachineId: params.targetFolderMachineId } : {}),
        ...(params.targetFolderRootPath ? { targetFolderRootPath: params.targetFolderRootPath } : {}),
        ...(params.targetFolderServerId ? { targetFolderServerId: params.targetFolderServerId } : {}),
    };
}
