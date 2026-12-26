import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const platform = vi.hoisted(() => ({ OS: 'web' as string }));

vi.mock('react-native', () => ({
    Platform: {
        get OS() {
            return platform.OS;
        },
        select: (options: Record<string, unknown>) => options[platform.OS] ?? options.default,
    },
}));

/** `Typography.default()` writes a face in another way on each platform; each has to be read back as what it is. */
const PLATFORMS = [
    { name: 'the web on Linux', os: 'web', userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/130' },
    { name: 'the web on a Mac', os: 'web', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605' },
    { name: 'Android', os: 'android', userAgent: '' },
    { name: 'iOS', os: 'ios', userAgent: '' },
] as const;

describe.each(PLATFORMS)('readDefaultFontFace on $name', ({ os, userAgent }) => {
    beforeEach(() => {
        platform.OS = os;
        vi.resetModules();
        vi.stubGlobal('navigator', { userAgent });
    });
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it.each(['regular', 'italic', 'semiBold'] as const)('reads back the %s face', async (face) => {
        const { readDefaultFontFace, Typography } = await import('./Typography');
        const write = Typography.default as (weight: typeof face) => object;

        expect(readDefaultFontFace(write(face))).toBe(face);
    });

    it('reads a weight set beside the regular face, and leaves every other font alone', async () => {
        const { readDefaultFontFace, Typography } = await import('./Typography');

        expect(readDefaultFontFace({ ...Typography.default(), fontWeight: '600' })).toBe('semiBold');
        expect(readDefaultFontFace({ ...Typography.default(), fontWeight: 'bold' })).toBe('semiBold');
        expect(readDefaultFontFace({ ...Typography.default(), fontWeight: '400' })).toBe('regular');
        expect(readDefaultFontFace(Typography.mono())).toBeNull();
        expect(readDefaultFontFace(Typography.mono('semiBold'))).toBeNull();
        expect(readDefaultFontFace(Typography.logo())).toBeNull();
    });
});
