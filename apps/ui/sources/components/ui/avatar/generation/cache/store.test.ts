import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const STORE_KEY = 'avatar-generation-cache-v4';

const native = vi.hoisted(() => ({ values: new Map<string, string>(), constructed: 0 }));
vi.mock('react-native-mmkv', () => ({
    MMKV: class {
        constructor() {
            native.constructed += 1;
        }

        getString(key: string) {
            return native.values.get(key);
        }

        set(key: string, value: string) {
            native.values.set(key, value);
        }
    },
}));

describe('avatar generation store', () => {
    beforeEach(() => {
        vi.resetModules();
        native.values.clear();
        native.constructed = 0;
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('keeps avatars out of the browser storage and removes what earlier versions left there', async () => {
        const browser = new Map([[STORE_KEY, 'old'], ['avatar-generation-cache-v1', 'older'], ['other', 'kept']]);
        vi.stubGlobal('window', {});
        vi.stubGlobal('document', {});
        vi.stubGlobal('localStorage', {
            getItem: (key: string) => browser.get(key) ?? null,
            setItem: (key: string, value: string) => { browser.set(key, value); },
            removeItem: (key: string) => { browser.delete(key); },
        });
        const { writeAvatarRasterToStore, readAvatarRasterFromStore } = await import('./store');

        expect([...browser.keys()]).toEqual(['other']);
        writeAvatarRasterToStore('profile-raster', `data:image/png;base64,${'x'.repeat(40_000)}`);

        expect(readAvatarRasterFromStore('profile-raster')).toBeNull();
        expect([...browser.keys()]).toEqual(['other']);
        expect(native.constructed).toBe(0);
    });

    it('reads the entry of an earlier version and keeps the newest avatars on a phone', async () => {
        vi.stubGlobal('window', undefined);
        vi.stubGlobal('document', undefined);
        native.values.set(STORE_KEY, JSON.stringify({
            xmlEntries: { drawn: { updatedAt: 1, value: '<svg/>' } },
            rasterEntries: { old: { updatedAt: 1, value: 'data:old' }, broken: { updatedAt: 'x' } },
        }));
        const { writeAvatarRasterToStore, readAvatarRasterFromStore } = await import('./store');

        expect(readAvatarRasterFromStore('old')).toBe('data:old');
        expect(readAvatarRasterFromStore('broken')).toBeNull();
        for (let index = 0; index < 64; index += 1) writeAvatarRasterToStore(`new-${index}`, `data:${index}`);

        expect(readAvatarRasterFromStore('old')).toBeNull();
        expect(readAvatarRasterFromStore('new-0')).toBe('data:0');
        const stored = JSON.parse(native.values.get(STORE_KEY)!);
        expect(Object.keys(stored)).toEqual(['rasterEntries']);
        expect(Object.keys(stored.rasterEntries)).toHaveLength(64);
    });
});
