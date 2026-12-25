import type { ScmDiffArea } from '@piggercode/protocol';

import type { ScmCapabilities, ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';

export type ScmUiPolicy = {
    supportsIncludeExclude: boolean;
    supportsLineSelection: boolean;
    changeSetModel: 'index' | 'working-copy';
    supportedDiffAreas: ScmDiffArea[];
};

export type ScmStatusSummary = {
    changedFiles: number;
    includedFiles: number;
    pendingFiles: number;
    untrackedFiles: number;
};

export type ScmRemoteTarget = {
    remote: string;
    branch: string | null;
};

export type ScmUiBackendPlugin = {
    id: 'git' | 'sapling';
    displayName: string;
    mapCapabilitiesToUiPolicy: (snapshot: ScmWorkingSnapshot | null) => ScmUiPolicy;
    diffModeConfig: (snapshot: ScmWorkingSnapshot | null) => {
        defaultMode: ScmDiffArea;
        availableModes: ScmDiffArea[];
        labels: Record<ScmDiffArea, string>;
    };
    commitActionConfig: (snapshot: ScmWorkingSnapshot | null) => {
        label: string;
        supportsPathScopedCommit: boolean;
        supportsLineSelection: boolean;
    };
    remoteActionConfig: (snapshot: ScmWorkingSnapshot | null) => {
        fetch: boolean;
        pull: boolean;
        push: boolean;
        confirmationCopy: string;
    };
    inferRemoteTarget: (snapshot: ScmWorkingSnapshot | null) => ScmRemoteTarget;
    errorNormalizer: (input: unknown) => string;
    statusSummaryMapper: (snapshot: ScmWorkingSnapshot | null) => ScmStatusSummary | null;
};

/** The words for committing: a repository with a staging area commits what is staged, any other all changes. */
export function resolveCommitLabel(capabilities: ScmCapabilities | null | undefined): string {
    return t(resolveChangeSetModel(capabilities) === 'index' ? 'sourceControl.commit.staged' : 'sourceControl.commit.changes');
}

export function resolveChangeSetModel(capabilities: ScmCapabilities | null | undefined): 'index' | 'working-copy' {
    if (capabilities?.changeSetModel === 'index') return 'index';
    if (capabilities?.changeSetModel === 'working-copy') return 'working-copy';
    const includeExcludeSupported = capabilities?.writeInclude === true && capabilities?.writeExclude === true;
    return includeExcludeSupported ? 'index' : 'working-copy';
}

export function resolveSupportedDiffAreas(capabilities: ScmCapabilities | null | undefined): ScmDiffArea[] {
    if (capabilities?.supportedDiffAreas?.length) {
        return capabilities.supportedDiffAreas;
    }

    // Conservative fallback for legacy daemons.
    // Older CLI/daemon versions often support "included" and "pending" (or just "pending") but do NOT
    // implement a server-side "both" diff. Only surface "both" when explicitly advertised.
    return resolveChangeSetModel(capabilities) === 'index'
        ? ['included', 'pending']
        : ['pending'];
}
