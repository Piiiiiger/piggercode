import type { ScmUiBackendPlugin } from '@/scm/registry/scmUiBackendPlugin';
import { resolveChangeSetModel, resolveCommitLabel, resolveSupportedDiffAreas } from '@/scm/registry/scmUiBackendPlugin';
import { inferScmRemoteTarget } from '@piggercode/protocol';

export const saplingScmUiPlugin: ScmUiBackendPlugin = {
    id: 'sapling',
    displayName: 'Sapling',
    mapCapabilitiesToUiPolicy(snapshot) {
        const capabilities = snapshot?.capabilities;
        const supportsIncludeExclude = capabilities?.writeInclude === true && capabilities?.writeExclude === true;
        return {
            supportsIncludeExclude,
            supportsLineSelection: capabilities?.writeCommitLineSelection === true || supportsIncludeExclude,
            changeSetModel: resolveChangeSetModel(capabilities),
            supportedDiffAreas: resolveSupportedDiffAreas(capabilities),
        };
    },
    diffModeConfig(snapshot) {
        const availableModes = snapshot?.capabilities
            ? resolveSupportedDiffAreas(snapshot.capabilities)
            : (['pending'] as const);
        return {
            defaultMode: 'pending',
            availableModes: [...availableModes],
        };
    },
    commitActionConfig(snapshot) {
        return {
            label: resolveCommitLabel(snapshot?.capabilities),
            supportsPathScopedCommit: snapshot?.capabilities?.writeCommitPathSelection === true,
            supportsLineSelection: snapshot?.capabilities?.writeCommitLineSelection === true,
        };
    },
    inferRemoteTarget(snapshot) {
        return inferScmRemoteTarget({
            upstream: snapshot?.branch.upstream,
            head: snapshot?.branch.head,
            allowHeadFallback: false,
        });
    },
};
