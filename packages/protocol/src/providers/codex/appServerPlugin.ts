import { z } from 'zod';

export const CodexAppServerPluginSummarySchema = z
  .object({
    id: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
    displayName: z.string().min(1).optional(),
    description: z.string().min(1).optional(),
    path: z.string().min(1).optional(),
    installed: z.boolean().optional(),
    enabled: z.boolean().optional(),
    installPolicy: z.string().min(1).optional(),
  })
  .passthrough();
export type CodexAppServerPluginSummary = z.infer<typeof CodexAppServerPluginSummarySchema>;
