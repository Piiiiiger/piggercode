import { z } from 'zod';

export const MachineReplacementReasonSchema = z.string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[a-z][a-z0-9_:-]*$/u);

export type MachineReplacementReason = z.infer<typeof MachineReplacementReasonSchema>;

export const MachineReplacementFieldsSchema = z.object({
  replacesMachineId: z.string().trim().min(1).optional(),
  replacementReason: MachineReplacementReasonSchema.optional(),
});

export type MachineReplacementFields = z.infer<typeof MachineReplacementFieldsSchema>;

export type MachineReplacementRegistrationIntent = Readonly<{
  replacesMachineId: string;
  replacementReason: MachineReplacementReason;
}>;
