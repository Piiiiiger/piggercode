import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import { resolveCommitLabel, type ScmUiBackendPlugin } from './scmUiBackendPlugin';
import { gitScmUiPlugin } from '@/scm/backends/git/plugin';
import { saplingScmUiPlugin } from '@/scm/backends/sapling/plugin';
import { inferScmRemoteTarget } from '@piggercode/protocol';

const fallbackPlugin: ScmUiBackendPlugin = {
    id: 'git',
    displayName: 'Source control',
    mapCapabilitiesToUiPolicy(snapshot) {
        const supportsIncludeExclude = snapshot?.capabilities?.writeInclude === true
            && snapshot?.capabilities?.writeExclude === true;
        return {
            supportsIncludeExclude,
            supportsLineSelection: supportsIncludeExclude,
            changeSetModel: supportsIncludeExclude ? 'index' : 'working-copy',
            supportedDiffAreas: supportsIncludeExclude ? ['included', 'pending', 'both'] : ['pending', 'both'],
        };
    },
    diffModeConfig(snapshot) {
        const supportsIncludeExclude = snapshot?.capabilities?.writeInclude === true
            && snapshot?.capabilities?.writeExclude === true;
        const availableModes = supportsIncludeExclude ? (['included', 'pending'] as const) : (['pending'] as const);
        return {
            defaultMode: availableModes.includes('pending') ? 'pending' : (availableModes[0] ?? 'pending'),
            availableModes: [...availableModes],
        };
    },
    commitActionConfig(snapshot) {
        return {
            label: resolveCommitLabel(snapshot?.capabilities),
            supportsPathScopedCommit: true,
            supportsLineSelection: snapshot?.capabilities?.writeInclude === true
                && snapshot?.capabilities?.writeExclude === true,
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

const scmUiPlugins: readonly ScmUiBackendPlugin[] = [gitScmUiPlugin, saplingScmUiPlugin];

function buildPluginMap() {
    const map = new Map<string, ScmUiBackendPlugin>();
    for (const plugin of scmUiPlugins) {
        if (map.has(plugin.id)) {
            throw new Error(`Duplicate SCM UI backend plugin id: ${plugin.id}`);
        }
        map.set(plugin.id, plugin);
    }
    return map;
}

const scmPluginMap = buildPluginMap();

export const scmUiBackendRegistry = {
    getPlugin(backendId: string | null | undefined): ScmUiBackendPlugin {
        if (!backendId) return fallbackPlugin;
        return scmPluginMap.get(backendId) ?? fallbackPlugin;
    },
    getPluginForSnapshot(snapshot: ScmWorkingSnapshot | null): ScmUiBackendPlugin {
        return scmUiBackendRegistry.getPlugin(snapshot?.repo?.backendId);
    },
    assertRegistryValid(): void {
        void buildPluginMap();
    },
};
