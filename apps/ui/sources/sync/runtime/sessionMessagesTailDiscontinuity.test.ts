import { describe, expect, it } from 'vitest';

import {
    applyTailDiscontinuityOpaqueForwardPage,
    openTailDiscontinuityFromSnapshot,
    openTailDiscontinuityFromOpaqueSnapshot,
} from './sessionMessagesTailDiscontinuity';

describe('openTailDiscontinuityFromSnapshot', () => {
    it('opens a discontinuity when the snapshot island starts above the contiguous prefix', () => {
        const record = openTailDiscontinuityFromSnapshot({
            prev: null,
            prefixMaxSeq: 410,
            snapshotMinSeq: 1951,
        });
        expect(record).toEqual({ kind: 'seq', prefixMaxSeq: 410, walkCursor: 1951 });
    });

    it('does not open on a contiguous or overlapping snapshot', () => {
        expect(openTailDiscontinuityFromSnapshot({
            prev: null,
            prefixMaxSeq: 410,
            snapshotMinSeq: 411,
        })).toBeNull();
        expect(openTailDiscontinuityFromSnapshot({
            prev: null,
            prefixMaxSeq: 410,
            snapshotMinSeq: 380,
        })).toBeNull();
    });

    it('does not open when there was no prior materialized content', () => {
        expect(openTailDiscontinuityFromSnapshot({
            prev: null,
            prefixMaxSeq: 0,
            snapshotMinSeq: 1951,
        })).toBeNull();
    });

    it('keeps the deepest prefix on a stacked reset while a discontinuity is already open', () => {
        const first = openTailDiscontinuityFromSnapshot({
            prev: null,
            prefixMaxSeq: 410,
            snapshotMinSeq: 1951,
        });
        // A second large gap opens while the first hole is still unfilled: the island head
        // advanced to 2600, the new snapshot starts at 5000. The walk restarts from the new
        // island but must still bridge all the way down to the ORIGINAL prefix.
        const second = openTailDiscontinuityFromSnapshot({
            prev: first,
            prefixMaxSeq: 2600,
            snapshotMinSeq: 5000,
        });
        expect(second).toEqual({ kind: 'seq', prefixMaxSeq: 410, walkCursor: 5000 });
    });

    it('keeps the open record when a later snapshot is contiguous with the island', () => {
        const first = openTailDiscontinuityFromSnapshot({
            prev: null,
            prefixMaxSeq: 410,
            snapshotMinSeq: 1951,
        });
        const unchanged = openTailDiscontinuityFromSnapshot({
            prev: first,
            prefixMaxSeq: 2000,
            snapshotMinSeq: 1990,
        });
        expect(unchanged).toBe(first);
    });
});

describe('opaque tail discontinuity', () => {
    it('reveals later visible forward rows after an absorbed snapshot without changing the recovery walk', () => {
        const gap = openTailDiscontinuityFromOpaqueSnapshot({
            prev: null, prefixMessageIds: ['old-source'], prefixMaterializedMessageIds: ['old-tool'],
            snapshotMessageIds: ['absorbed-result'], snapshotMaterializedMessageIds: ['old-tool'], nextCursor: 'older-gap',
        })!;
        expect(applyTailDiscontinuityOpaqueForwardPage({ prev: gap, pageMaterializedMessageIds: ['old-tool'] })).toBe(gap);
        const revealed = applyTailDiscontinuityOpaqueForwardPage({ prev: gap, pageMaterializedMessageIds: ['old-tool', 'new-text', 'new-text'] });
        expect(revealed).toEqual({ ...gap, boundaryMessageIds: ['new-text'] });
        expect(applyTailDiscontinuityOpaqueForwardPage({ prev: revealed, pageMaterializedMessageIds: ['later-text'] })).toBe(revealed);
    });

    it('does not open on source overlap and does not invent a boundary for invisible snapshot rows', () => {
        expect(openTailDiscontinuityFromOpaqueSnapshot({
            prev: null, prefixMessageIds: ['same'], prefixMaterializedMessageIds: ['same-row'],
            snapshotMessageIds: ['same', 'new'], snapshotMaterializedMessageIds: ['same-row', 'new-row'], nextCursor: 'older',
        })).toBeNull();
        expect(openTailDiscontinuityFromOpaqueSnapshot({
            prev: null, prefixMessageIds: ['old'], prefixMaterializedMessageIds: ['old-row'],
            snapshotMessageIds: ['invisible'], snapshotMaterializedMessageIds: [], nextCursor: 'older',
        })).toMatchObject({ boundaryMessageIds: [] });
    });
});
