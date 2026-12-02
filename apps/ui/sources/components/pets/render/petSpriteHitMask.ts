import * as React from 'react';
import { Platform } from 'react-native';
import type { ImageProps } from 'expo-image';
import {
    PET_ANIMATION_ROWS_V1,
    PET_ATLAS_V1,
    type PetAnimationStateV1,
} from '@piggercode/protocol';

export const PET_SPRITE_HIT_MASK_GRID_SIZE = 32;
const PET_SPRITE_HIT_MASK_ALPHA_THRESHOLD = 16;
const MAX_CACHED_ATLAS_HIT_MASKS = 24;

export type PetSpriteHitBounds = Readonly<{
    leftRatio: number;
    topRatio: number;
    widthRatio: number;
    heightRatio: number;
}>;

export type PetSpriteStateHitGeometry = Readonly<{
    mask: readonly number[];
    tightBounds: PetSpriteHitBounds;
}>;

export type PetSpriteAtlasHitMasks = Readonly<{
    byState: Readonly<Record<PetAnimationStateV1, PetSpriteStateHitGeometry>>;
}>;

const hitMasksCacheByUri = new Map<string, PetSpriteAtlasHitMasks>();
const inFlightHitMasksByUri = new Map<string, Promise<PetSpriteAtlasHitMasks | null>>();

function computeRowHitGeometry(
    rgba: Uint8Array | Uint8ClampedArray,
    atlasWidth: number,
    rowIndex: number,
    frameCount: number,
): PetSpriteStateHitGeometry | null {
    const gridSize = PET_SPRITE_HIT_MASK_GRID_SIZE;
    const rawGrid = new Uint8Array(gridSize * gridSize);
    const cellWidth = PET_ATLAS_V1.cellWidth;
    const cellHeight = PET_ATLAS_V1.cellHeight;
    const rowOffsetY = rowIndex * cellHeight;
    let anyOpaque = false;

    for (let frame = 0; frame < frameCount; frame += 1) {
        const frameOffsetX = frame * cellWidth;
        for (let y = 0; y < cellHeight; y += 1) {
            const gy = Math.min(gridSize - 1, Math.floor((y * gridSize) / cellHeight));
            const rowBase = ((rowOffsetY + y) * atlasWidth + frameOffsetX) * 4;
            for (let x = 0; x < cellWidth; x += 1) {
                const alpha = rgba[rowBase + (x * 4) + 3] ?? 0;
                if (alpha < PET_SPRITE_HIT_MASK_ALPHA_THRESHOLD) continue;
                const gx = Math.min(gridSize - 1, Math.floor((x * gridSize) / cellWidth));
                rawGrid[(gy * gridSize) + gx] = 1;
                anyOpaque = true;
            }
        }
    }

    if (!anyOpaque) {
        return null;
    }

    const mask: number[] = new Array<number>(gridSize).fill(0);
    let minGx = gridSize;
    let maxGx = -1;
    let minGy = gridSize;
    let maxGy = -1;

    for (let gy = 0; gy < gridSize; gy += 1) {
        let rowBits = 0;
        for (let gx = 0; gx < gridSize; gx += 1) {
            let hit = false;
            for (let dy = -1; dy <= 1 && !hit; dy += 1) {
                const ny = gy + dy;
                if (ny < 0 || ny >= gridSize) continue;
                for (let dx = -1; dx <= 1; dx += 1) {
                    const nx = gx + dx;
                    if (nx < 0 || nx >= gridSize) continue;
                    if (rawGrid[(ny * gridSize) + nx] === 1) {
                        hit = true;
                        break;
                    }
                }
            }
            if (hit) {
                rowBits = (rowBits | (1 << gx)) >>> 0;
                if (gx < minGx) minGx = gx;
                if (gx > maxGx) maxGx = gx;
                if (gy < minGy) minGy = gy;
                if (gy > maxGy) maxGy = gy;
            }
        }
        mask[gy] = rowBits >>> 0;
    }

    if (maxGx < minGx || maxGy < minGy) {
        return null;
    }

    return {
        mask,
        tightBounds: {
            leftRatio: minGx / gridSize,
            topRatio: minGy / gridSize,
            widthRatio: ((maxGx - minGx) + 1) / gridSize,
            heightRatio: ((maxGy - minGy) + 1) / gridSize,
        },
    };
}

export function computePetAtlasHitMasksFromRgba(
    rgba: Uint8Array | Uint8ClampedArray,
    width: number,
    height: number,
): PetSpriteAtlasHitMasks | null {
    if (
        width !== PET_ATLAS_V1.width
        || height !== PET_ATLAS_V1.height
        || rgba.length < width * height * 4
    ) {
        return null;
    }

    const partial = {} as Partial<Record<PetAnimationStateV1, PetSpriteStateHitGeometry>>;
    let fallbackGeometry: PetSpriteStateHitGeometry | null = null;

    for (const rowSpec of PET_ANIMATION_ROWS_V1) {
        const geometry = computeRowHitGeometry(rgba, width, rowSpec.row, rowSpec.frames);
        if (geometry) {
            partial[rowSpec.state] = geometry;
            if (!fallbackGeometry || rowSpec.state === 'idle') {
                fallbackGeometry = geometry;
            }
        }
    }

    if (!fallbackGeometry) {
        return null;
    }

    const byState = {} as Record<PetAnimationStateV1, PetSpriteStateHitGeometry>;
    for (const rowSpec of PET_ANIMATION_ROWS_V1) {
        byState[rowSpec.state] = partial[rowSpec.state] ?? fallbackGeometry;
    }

    return { byState };
}

export function isPointInsidePetHitMask(
    mask: readonly number[] | null | undefined,
    normalizedX: number,
    normalizedY: number,
): boolean {
    if (
        !Number.isFinite(normalizedX)
        || !Number.isFinite(normalizedY)
        || normalizedX < 0
        || normalizedX > 1
        || normalizedY < 0
        || normalizedY > 1
    ) {
        return false;
    }
    if (!mask || mask.length !== PET_SPRITE_HIT_MASK_GRID_SIZE) {
        return true;
    }
    const gridSize = PET_SPRITE_HIT_MASK_GRID_SIZE;
    const gx = Math.min(gridSize - 1, Math.max(0, Math.floor(normalizedX * gridSize)));
    const gy = Math.min(gridSize - 1, Math.max(0, Math.floor(normalizedY * gridSize)));
    const rowBits = mask[gy] ?? 0;
    return ((rowBits >>> gx) & 1) === 1;
}

function resolveSpritesheetUri(source: ImageProps['source'] | undefined): string | null {
    if (!source) return null;
    if (typeof source === 'string') {
        const trimmed = source.trim();
        return trimmed.length > 0 ? trimmed : null;
    }
    if (typeof source === 'object' && !Array.isArray(source) && 'uri' in source && typeof source.uri === 'string') {
        const trimmed = source.uri.trim();
        return trimmed.length > 0 ? trimmed : null;
    }
    return null;
}

function rememberCachedHitMasks(uri: string, masks: PetSpriteAtlasHitMasks): void {
    if (hitMasksCacheByUri.has(uri)) {
        hitMasksCacheByUri.delete(uri);
    } else if (hitMasksCacheByUri.size >= MAX_CACHED_ATLAS_HIT_MASKS) {
        const oldestKey = hitMasksCacheByUri.keys().next().value;
        if (typeof oldestKey === 'string') {
            hitMasksCacheByUri.delete(oldestKey);
        }
    }
    hitMasksCacheByUri.set(uri, masks);
}

function decodeSpritesheetHitMasks(uri: string): Promise<PetSpriteAtlasHitMasks | null> {
    const cached = hitMasksCacheByUri.get(uri);
    if (cached) {
        return Promise.resolve(cached);
    }
    const existingInFlight = inFlightHitMasksByUri.get(uri);
    if (existingInFlight) {
        return existingInFlight;
    }

    const ImageCtor = (globalThis as { Image?: typeof Image }).Image;
    const documentRef = globalThis.document;
    if (typeof ImageCtor !== 'function' || typeof documentRef?.createElement !== 'function') {
        return Promise.resolve(null);
    }

    const task = new Promise<PetSpriteAtlasHitMasks | null>((resolve) => {
        const img = new ImageCtor();
        img.decoding = 'async';
        img.onload = () => {
            try {
                const width = img.naturalWidth || img.width;
                const height = img.naturalHeight || img.height;
                if (width !== PET_ATLAS_V1.width || height !== PET_ATLAS_V1.height) {
                    resolve(null);
                    return;
                }
                const canvas = documentRef.createElement('canvas');
                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext?.('2d', { willReadFrequently: true });
                if (!ctx) {
                    resolve(null);
                    return;
                }
                ctx.clearRect(0, 0, width, height);
                ctx.drawImage(img, 0, 0, width, height);
                const imageData = ctx.getImageData(0, 0, width, height);
                const masks = computePetAtlasHitMasksFromRgba(imageData.data, width, height);
                if (masks) {
                    rememberCachedHitMasks(uri, masks);
                }
                resolve(masks);
            } catch {
                resolve(null);
            }
        };
        img.onerror = () => resolve(null);
        img.src = uri;
    }).finally(() => {
        inFlightHitMasksByUri.delete(uri);
    });

    inFlightHitMasksByUri.set(uri, task);
    return task;
}

export function usePetSpriteHitMasks(source: ImageProps['source'] | undefined): PetSpriteAtlasHitMasks | null {
    const uri = Platform.OS === 'web' ? resolveSpritesheetUri(source) : null;
    const [masks, setMasks] = React.useState<PetSpriteAtlasHitMasks | null>(
        () => (uri ? hitMasksCacheByUri.get(uri) ?? null : null),
    );

    React.useEffect(() => {
        if (!uri) {
            setMasks(null);
            return undefined;
        }
        const cached = hitMasksCacheByUri.get(uri);
        if (cached) {
            setMasks(cached);
            return undefined;
        }
        let active = true;
        void decodeSpritesheetHitMasks(uri).then((resolved) => {
            if (active) {
                setMasks(resolved);
            }
        });
        return () => {
            active = false;
        };
    }, [uri]);

    return masks;
}
