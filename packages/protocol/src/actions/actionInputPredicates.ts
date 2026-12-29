import { z } from 'zod';

export const ActionInputPathSchema = z.string().min(1);
export type ActionInputPath = z.infer<typeof ActionInputPathSchema>;

export const ActionInputPrimitiveSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export type ActionInputPrimitive = z.infer<typeof ActionInputPrimitiveSchema>;

export const ActionInputPredicateSchema: z.ZodType<any> = z.lazy(() =>
  z.union([
    z
      .object({
        op: z.literal('truthy'),
        path: ActionInputPathSchema,
      })
      .strict(),
    z
      .object({
        op: z.literal('eq'),
        path: ActionInputPathSchema,
        value: ActionInputPrimitiveSchema,
      })
      .strict(),
    z
      .object({
        op: z.literal('includes'),
        path: ActionInputPathSchema,
        value: z.string().min(1),
      })
      .strict(),
    z
      .object({
        op: z.literal('not'),
        predicate: ActionInputPredicateSchema,
      })
      .strict(),
    z
      .object({
        op: z.literal('and'),
        all: z.array(ActionInputPredicateSchema).min(1),
      })
      .strict(),
    z
      .object({
        op: z.literal('or'),
        any: z.array(ActionInputPredicateSchema).min(1),
      })
      .strict(),
  ]),
);
export type ActionInputPredicate = z.infer<typeof ActionInputPredicateSchema>;

