import { describe, expect, it } from 'vitest';
import { PET_ATLAS_V1 } from '@piggercode/protocol';

import {
    computePetAtlasHitMasksFromRgba,
    isPointInsidePetHitMask,
    PET_SPRITE_HIT_MASK_GRID_SIZE,
} from './petSpriteHitMask';

function createTestAtlasRgba(paintPixel: (row: number, frame: number, x: number, y: number) => number): Uint8Array {
    const rgba = new Uint8Array(PET_ATLAS_V1.width * PET_ATLAS_V1.height * 4);
    for (let row = 0; row < PET_ATLAS_V1.rows; row += 1) {
        for (let frame = 0; frame < PET_ATLAS_V1.columns; frame += 1) {
            for (let y = 0; y < PET_ATLAS_V1.cellHeight; y += 1) {
                for (let x = 0; x < PET_ATLAS_V1.cellWidth; x += 1) {
                    const alpha = paintPixel(row, frame, x, y);
                    if (alpha <= 0) continue;
                    const gx = (frame * PET_ATLAS_V1.cellWidth) + x;
                    const gy = (row * PET_ATLAS_V1.cellHeight) + y;
                    const idx = ((gy * PET_ATLAS_V1.width) + gx) * 4;
                    rgba[idx] = 255;
                    rgba[idx + 1] = 180;
                    rgba[idx + 2] = 200;
                    rgba[idx + 3] = alpha;
                }
            }
        }
    }
    return rgba;
}

describe('petSpriteHitMask', () => {
    it('builds dilated 32x32 state masks and tight bounds that exclude empty space around the pet', () => {
        const rgba = createTestAtlasRgba((row, frame, x, y) => {
            if (row === 0 && frame < 6 && x >= 48 && x < 144 && y >= 64 && y < 176) {
                return 255;
            }
            if (row !== 0 && frame === 0 && x >= 60 && x < 132 && y >= 72 && y < 172) {
                return 255;
            }
            return 0;
        });

        const masks = computePetAtlasHitMasksFromRgba(rgba, PET_ATLAS_V1.width, PET_ATLAS_V1.height);

        expect(masks).not.toBeNull();
        const idle = masks!.byState.idle;
        expect(idle.mask).toHaveLength(PET_SPRITE_HIT_MASK_GRID_SIZE);
        expect(isPointInsidePetHitMask(idle.mask, 0.5, 0.6)).toBe(true);
        expect(isPointInsidePetHitMask(idle.mask, 0.05, 0.6)).toBe(false);
        expect(isPointInsidePetHitMask(idle.mask, 0.95, 0.6)).toBe(false);
        expect(isPointInsidePetHitMask(idle.mask, 0.5, 0.08)).toBe(false);
        expect(isPointInsidePetHitMask(idle.mask, 0.5, 0.96)).toBe(false);
        expect(idle.tightBounds.leftRatio).toBeGreaterThan(0.18);
        expect(idle.tightBounds.topRatio).toBeGreaterThan(0.24);
        expect(idle.tightBounds.widthRatio).toBeLessThan(0.65);
        expect(idle.tightBounds.heightRatio).toBeLessThan(0.68);
    });

    it('returns null when an atlas has no visible pixels so callers safely fall back', () => {
        const empty = new Uint8Array(PET_ATLAS_V1.width * PET_ATLAS_V1.height * 4);
        expect(computePetAtlasHitMasksFromRgba(empty, PET_ATLAS_V1.width, PET_ATLAS_V1.height)).toBeNull();
    });
});
