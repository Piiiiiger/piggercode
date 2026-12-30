import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildServerFeaturesResponse } from './serverFeaturesTestUtils';
import { renderHookAndCollectValues } from './serverFeatureHookHarness.testHelpers';
import { resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { getStorage } from '@/sync/domains/state/storage';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

// Known to the app alone, but it needs `attachments.uploads`, which only the server knows.
const FEATURE_ID = 'providers.codex.appServer.structuredInput';

const initialStorageState = getStorage().getState();

beforeEach(() => {
    resetServerFeaturesClientForTests();
    getStorage().setState(initialStorageState, true);
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('useFeatureDecision for a feature of the app that depends on one of the server', () => {
    it('asks the server about the dependency', async () => {
        const fetchMock = vi.fn<
            (input: unknown, init?: unknown) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>
        >(async () => ({
            ok: true,
            status: 200,
            json: async () => buildServerFeaturesResponse({ attachmentsUploadsEnabled: true }),
        }));
        vi.stubGlobal('fetch', fetchMock as any);

        getStorage().getState().applySettingsLocal({
            experiments: true,
            featureToggles: {},
        });

        const { useFeatureDecision } = await import('./useFeatureDecision');
        const seen = await renderHookAndCollectValues(() => useFeatureDecision(FEATURE_ID));

        const toUrlString = (input: unknown): string => {
            if (typeof input === 'string') return input;
            if (input instanceof URL) return input.toString();
            if (input && typeof (input as Request).url === 'string') return (input as Request).url;
            return String(input);
        };

        const serverFeaturesCall = fetchMock.mock.calls.find(([input]) => toUrlString(input).includes('/v1/features'));
        expect(serverFeaturesCall).toBeTruthy();

        expect(seen.at(-1)?.state).toBe('enabled');
        expect(seen.at(-1)?.blockedBy).toBeNull();
    }, 30_000);

    it('is off when the server has turned the dependency off', async () => {
        const fetchMock = vi.fn(async () => ({
            ok: true,
            status: 200,
            json: async () => buildServerFeaturesResponse({ attachmentsUploadsEnabled: false }),
        }));
        vi.stubGlobal('fetch', fetchMock as any);

        getStorage().getState().applySettingsLocal({
            experiments: true,
            featureToggles: {},
        });

        const { useFeatureDecision } = await import('./useFeatureDecision');
        const seen = await renderHookAndCollectValues(() => useFeatureDecision(FEATURE_ID));

        expect(fetchMock).toHaveBeenCalled();
        expect(seen.at(-1)?.state).toBe('disabled');
        expect(seen.at(-1)?.blockedBy).toBe('dependency');
        expect(seen.at(-1)?.blockerCode).toBe('dependency_disabled');
    }, 30_000);
});
