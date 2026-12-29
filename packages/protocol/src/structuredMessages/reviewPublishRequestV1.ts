import { z } from 'zod';

import { ReviewFindingSchema } from '../reviews/ReviewFinding.js';

export const ReviewPublishRequestV1Schema = z.object({
  sourceRunRef: z.object({
    runId: z.string().min(1),
    callId: z.string().min(1),
    backendId: z.string().min(1),
  }).passthrough(),
  findingIds: z.array(z.string().min(1)).min(1),
  publishedFindings: z.array(ReviewFindingSchema).min(1),
  threadRefs: z.array(z.string().min(1)).optional(),
}).passthrough();

export type ReviewPublishRequestV1 = z.infer<typeof ReviewPublishRequestV1Schema>;
