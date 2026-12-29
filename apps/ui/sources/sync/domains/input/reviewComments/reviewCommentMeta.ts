import { z } from 'zod';

import { isLineContentHash, type LineContentHash } from '@/utils/text/lineContentHash';

const LineContentHashSchema = z.custom<LineContentHash>(isLineContentHash);

export const ReviewCommentAnchorSchema = z.union([
    z.object({
        kind: z.literal('fileLine'),
        startLine: z.number().int().positive(),
        lineHash: LineContentHashSchema.optional(),
    }),
    z.object({
        kind: z.literal('diffLine'),
        startLine: z.number().int().positive(),
        side: z.enum(['before', 'after']),
        oldLine: z.number().int().positive().nullable(),
        newLine: z.number().int().positive().nullable(),
        lineHash: LineContentHashSchema.optional(),
    }),
    z.object({
        kind: z.literal('line'),
        filePath: z.string(),
        line: z.number().int().positive(),
        side: z.enum(['before', 'after']).optional(),
        lineHash: LineContentHashSchema.optional(),
    }),
    z.object({
        kind: z.literal('range'),
        filePath: z.string(),
        startLine: z.number().int().positive(),
        endLine: z.number().int().positive(),
        side: z.enum(['before', 'after']).optional(),
        startLineHash: LineContentHashSchema.optional(),
        endLineHash: LineContentHashSchema.optional(),
        selectedTextHash: LineContentHashSchema.optional(),
    }).refine((anchor) => anchor.endLine >= anchor.startLine, {
        message: 'endLine must be greater than or equal to startLine',
        path: ['endLine'],
    }),
]);

export const ReviewCommentSnapshotSchema = z.object({
    selectedLines: z.array(z.string()).readonly(),
    beforeContext: z.array(z.string()).readonly(),
    afterContext: z.array(z.string()).readonly(),
});

export const ReviewCommentDraftSchema = z.object({
    id: z.string(),
    filePath: z.string(),
    source: z.enum(['file', 'diff']),
    anchor: ReviewCommentAnchorSchema,
    snapshot: ReviewCommentSnapshotSchema,
    body: z.string(),
    createdAt: z.number(),
});
