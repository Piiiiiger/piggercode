import { afterEach, describe, expect, it } from 'vitest';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';

import { useSessionAttentionStandingInputs } from './useSessionAttentionStandingInputs';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(async () => {
    await standardCleanup();
    storage.getState().applySettingsLocal({ sessionListLayoutV1: 'explorer', sessionListAttentionPromotionModeV1: 'global' });
});

describe('useSessionAttentionStandingInputs', () => {
    it('offers to keep a session among the ones that need attention wherever the list has a place for them', async () => {
        const offered = async (layout: 'explorer' | 'list', mode: 'off' | 'global') => {
            storage.getState().applySettingsLocal({ sessionListLayoutV1: layout, sessionListAttentionPromotionModeV1: mode });
            const hook = await renderHook(() => useSessionAttentionStandingInputs({}));
            return hook.getCurrent().actionEnabled;
        };

        expect(await offered('list', 'global')).toBe(true);
        expect(await offered('list', 'off')).toBe(false);
        // The groups above the explorer always show, so a session kept there must be able to leave again.
        expect(await offered('explorer', 'off')).toBe(true);
    });
});
