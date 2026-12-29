import { z } from 'zod';

export const ClaudeSdkSkillsOptionSchema = z.union([z.literal('all'), z.array(z.string().trim().min(1))]);
export type ClaudeSdkSkillsOption = z.infer<typeof ClaudeSdkSkillsOptionSchema>;
