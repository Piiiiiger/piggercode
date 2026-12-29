import { afterEach, describe, expect, it, vi } from 'vitest';

import { stubServerFeaturesFetch } from '@/hooks/server/serverFeaturesTestUtils';
import { renderHookAndCollectValues } from '@/hooks/server/serverFeatureHookHarness.testHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
});

/** A session is shared with friends only: without them the page of the session's sharing has nothing to offer. */
async function sharingOffered(friendsInApp: boolean): Promise<boolean | undefined> {
    vi.resetModules();
    stubServerFeaturesFetch({ friendsEnabled: true });
    const { getStorage } = await import('@/sync/domains/state/storage');
    getStorage().getState().applySettingsLocal({
        experiments: friendsInApp,
        featureToggles: { 'social.friends': friendsInApp },
    });
    const { useSessionSharingSupport } = await import('./useSessionSharingSupport');
    return (await renderHookAndCollectValues(() => useSessionSharingSupport())).at(-1);
}

describe('useSessionSharingSupport', () => {
    it('is offered when the relay shares sessions and friends are on', async () => {
        expect(await sharingOffered(true)).toBe(true);
    });

    it('is not offered while friends are off in the app', async () => {
        expect(await sharingOffered(false)).toBe(false);
    });
});
