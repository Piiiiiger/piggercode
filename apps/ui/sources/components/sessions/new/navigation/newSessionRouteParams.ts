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

type RouteParams = Record<string, string | number | null | undefined | Array<string | number>>;

/** The choices the address of the new-session page can hold, whoever opened it. */
const NEW_SESSION_PARAM_KEYS = new Set([
    'agent',
    'agentType',
    'automation',
    'automationCronExpr',
    'automationDescription',
    'automationEnabled',
    'automationEveryMinutes',
    'automationName',
    'automationScheduleKind',
    'automationTimezone',
    'dataId',
    'directory',
    'draftId',
    'draftOrigin',
    'machineId',
    'path',
    'resumeSessionId',
    'spawnServerId',
    'worktree',
]);

function isRouteParamValue(value: unknown): value is RouteParams[string] {
    return value == null
        || typeof value === 'string'
        || typeof value === 'number'
        || (Array.isArray(value) && value.every((entry) => typeof entry === 'string' || typeof entry === 'number'));
}

function pickNewSessionRouteParams(params: object | undefined): RouteParams {
    const picked: RouteParams = {};
    for (const [key, value] of Object.entries(params ?? {})) {
        if (NEW_SESSION_PARAM_KEYS.has(key) && isRouteParamValue(value)) picked[key] = value;
    }
    return picked;
}

/** Changes a choice in the address of the open new-session page and keeps the others. */
export function replaceNewSessionRouteParams(params: Readonly<{
    navigation: Readonly<{
        getState: () => Readonly<{ index?: number; routes?: ReadonlyArray<Readonly<{ params?: object | undefined }>> }> | undefined;
    }>;
    // Expo Router's own type names every route of the app.
    router: Readonly<{ replace: (...args: any[]) => unknown }>;
    routeParams: RouteParams;
}>): void {
    const state = params.navigation.getState();
    const currentRoute = state?.routes?.[state.index ?? state.routes.length - 1];
    params.router.replace({
        pathname: '/new',
        params: { ...pickNewSessionRouteParams(currentRoute?.params), ...params.routeParams },
    });
}
