import { z } from 'zod';

import { SecretStringSchema } from '@/sync/encryption/secretSettings';

const SavedSecretSchema = z.object({
    id: z.string().min(1),
    name: z.string().min(1).max(100),
    kind: z.enum(['apiKey', 'token', 'password', 'other']).default('apiKey'),
    encryptedValue: SecretStringSchema,
    createdAt: z.number().default(() => Date.now()),
    updatedAt: z.number().default(() => Date.now()),
}).refine(({ encryptedValue }) => Boolean(encryptedValue.value?.trim() || encryptedValue.encryptedValue?.c), {
    path: ['encryptedValue'],
    message: 'Secret must include a value or encrypted value',
});

/**
 * The settings of the launch profiles, which the app had until 0.4.6. This app reads none of them; the account keeps
 * them, because older apps still use them. A change to one that was waiting to be sent when the app was updated is sent
 * as before, and the queue drops every key it has no schema for. Remove when no app up to 0.4.6 is left to update.
 */
export const RETIRED_LAUNCH_PROFILE_SETTING_SCHEMAS = {
    useProfiles: z.unknown(),
    profiles: z.unknown(),
    lastUsedProfile: z.unknown(),
    profileEnabledById: z.unknown(),
    favoriteProfiles: z.unknown(),
    secrets: z.array(SavedSecretSchema),
    secretBindingsByProfileId: z.unknown(),
} as const satisfies Readonly<Record<string, z.ZodTypeAny>>;
