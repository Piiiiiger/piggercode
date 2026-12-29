import { describe, expect, it, vi } from 'vitest';
import { FeaturesResponseSchema } from '@piggercode/protocol';

describe('featureDecisionRuntime (dependencies)', () => {
    it('disables a feature when a dependency is locally disabled', async () => {
        vi.resetModules();

        const { getStorage } = await import('@/sync/domains/state/storage');
        const storage = getStorage();
        storage.getState().applySettingsLocal({
            experiments: true,
            featureToggles: { 'connectedServices.quotas': true, connectedServices: false },
        });

        const settings = storage.getState().settings;
        const { resolveRuntimeFeatureDecisionFromSnapshot } = await import('./featureDecisionRuntime');

        const decision = resolveRuntimeFeatureDecisionFromSnapshot({
            featureId: 'connectedServices.quotas',
            settings,
            snapshot: {
                status: 'ready',
                features: FeaturesResponseSchema.parse({
                    features: { connectedServices: { enabled: true, quotas: { enabled: true } } },
                    capabilities: {},
                }),
            },
            scope: { scopeKind: 'runtime' },
        });

        expect(decision).not.toBeNull();
        expect(decision?.state).toBe('disabled');
        expect(decision?.blockedBy).toBe('dependency');
    });
});
