import { describe, expect, it } from 'vitest';

import type { MeshGradientThemeInput } from '@/components/ui/avatar/meshGradient/meshGradientTypes';

import { getCachedMeshGradientAvatarXml } from './avatarXml';

const theme = {
    surfaceBase: '#ffffff',
    surfaceInset: '#f8f8f8',
    surfaceElevated: '#eeeeee',
    secondaryForeground: '#6c6c70',
    accentColors: [
        '#007aff',
        '#34c759',
        '#ff9500',
        '#ffcc00',
        '#ff3b30',
        '#5856d6',
        '#af52de',
    ],
} satisfies MeshGradientThemeInput;

describe('mesh avatar XML cache', () => {
    it('draws an avatar and keeps another look of the same session apart', async () => {
        const params = { id: 'session-p14-e1', styleId: 'meshGradientRows', monochrome: false, theme } as const;

        const xml = getCachedMeshGradientAvatarXml(params);

        expect(xml).toContain('<svg');
        expect(getCachedMeshGradientAvatarXml(params)).toBe(xml);
        expect(getCachedMeshGradientAvatarXml({ ...params, monochrome: true })).not.toBe(xml);
    });
});
