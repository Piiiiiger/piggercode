import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => new Map<string, string>());
const storageBoundary = vi.hoisted(() => ({
    beforeNextSet: null as null | (() => void),
    getAllKeysCalls: 0,
}));

vi.mock('react-native-mmkv', () => {
    class MMKV {
        getString(key: string) {
            return store.get(key);
        }

        set(key: string, value: string) {
            const beforeSet = storageBoundary.beforeNextSet;
            storageBoundary.beforeNextSet = null;
            beforeSet?.();
            store.set(key, value);
        }

        delete(key: string) {
            store.delete(key);
        }

        getAllKeys() {
            storageBoundary.getAllKeysCalls += 1;
            return [...store.keys()];
        }

        clearAll() {
            store.clear();
        }
    }

    return { MMKV };
});

import {
    deletePersistedSessionViewport,
    loadPersistedSessionViewports,
    type PersistedSessionViewportV1,
} from './sessionViewportPersistence';
import { sessionViewportStorageKey } from './sessionLocalStateKeys';

function buildViewport(overrides: Partial<PersistedSessionViewportV1> = {}): PersistedSessionViewportV1 {
    return {
        isPinned: false,
        anchor: {
            kind: 'message',
            messageId: 'message-1',
            seq: 42,
            itemId: 'msg:message-1',
            itemOffsetPx: -24,
            capturedAtMs: 1_000,
        },
        offsetY: 420,
        lastUpdatedAt: 2_000,
        ...overrides,
    };
}

describe('session viewport persistence', () => {
    beforeEach(() => {
        store.clear();
        storageBoundary.beforeNextSet = null;
        storageBoundary.getAllKeysCalls = 0;
    });

    it('sanitizes malformed persisted payloads instead of throwing', () => {
        store.set(sessionViewportStorageKey(), 'not-json');
        expect(loadPersistedSessionViewports()).toEqual({});

        store.set(sessionViewportStorageKey(), JSON.stringify({
            'session-valid': buildViewport(),
            'session-bad-anchor-seq': buildViewport({
                anchor: {
                    kind: 'message',
                    messageId: 'message-2',
                    seq: Number.NaN,
                    itemId: 'msg:message-2',
                    itemOffsetPx: 4,
                    capturedAtMs: 1_000,
                },
            }),
            'session-not-object': 7,
            'session-bad-updated-at': buildViewport({ lastUpdatedAt: Number.POSITIVE_INFINITY }),
        }));

        const loaded = loadPersistedSessionViewports();
        expect(Object.keys(loaded).sort()).toEqual(['session-bad-anchor-seq', 'session-valid']);
        expect(loaded['session-valid']).toEqual(buildViewport());
        // Invalid seq degrades to null without dropping the identity anchor.
        expect(loaded['session-bad-anchor-seq']?.anchor).toMatchObject({ messageId: 'message-2', seq: null });
    });

    it('deleting an absent record does not create or rewrite storage', () => {
        deletePersistedSessionViewport('session-unknown');
        expect(store.has(sessionViewportStorageKey())).toBe(false);
    });

});
