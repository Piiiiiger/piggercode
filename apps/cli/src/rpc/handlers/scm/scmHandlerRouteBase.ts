import type { ScmSharedFolderRouting } from '@/scm/rpc/sharedFolderForward';
import type { ScmFilesystemAccessPolicy } from '@/scm/runtime';
import type { ScmConnectedAccountCredentialResolver } from '@/scm/types';

export type ScmHandlerRouteBase = Readonly<{
    workingDirectory: string;
    accessPolicy?: ScmFilesystemAccessPolicy;
    connectedAccounts?: ScmConnectedAccountCredentialResolver;
    /** How this machine reaches the computers whose folders are mounted here (`routeScmInSharedFolder`). */
    sharedFolders?: ScmSharedFolderRouting;
}>;

export type ScmMutatingRouteRunner = <TResponse>(
    run: () => Promise<TResponse>,
) => Promise<TResponse>;
