export const treeRowId = Object.freeze({
    folder: (id: string) => `folder:${id.trim()}`,
    session: (serverId: string, sessionId: string) => `session:${serverId.trim()}:${sessionId.trim()}`,
    workspaceRoot: (workspaceKey: string) => `workspace-root:${workspaceKey.trim()}`,
});
