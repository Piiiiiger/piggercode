import {
    defineSettingDefinitions,
} from '@piggercode/protocol';
import { z } from 'zod';
import { AIBackendProfileSchema } from '@/sync/domains/profiles/profileCompatibility';
import { SavedSecretSchema } from '../../savedSecretTypes';

export const ACCOUNT_PROFILES_SETTING_DEFINITIONS = defineSettingDefinitions({
    profiles: {
        schema: z.array(AIBackendProfileSchema),
        default: [],
        description: 'User-defined profiles for AI backend and environment variables',
        storageScope: 'account',
    },
    lastUsedProfile: {
        schema: z.string().nullable(),
        default: null,
        description: 'Last selected profile for new sessions',
        storageScope: 'account',
    },
    profileEnabledById: {
        schema: z.record(z.string(), z.boolean()).default({}),
        default: {},
        description: 'Per-profile enable/disable overrides for picker visibility',
        storageScope: 'account',
    },
    secrets: {
        schema: z.array(SavedSecretSchema).default([]),
        default: [],
        description: 'Saved secrets (encrypted settings). Values are never re-displayed in UI.',
        storageScope: 'account',
    },
    secretBindingsByProfileId: {
        schema: z.record(z.string(), z.record(z.string(), z.string())).default({}),
        default: {},
        description: 'Default saved secret ID per profile and env var name',
        storageScope: 'account',
    },
});
