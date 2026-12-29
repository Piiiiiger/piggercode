import {
    PromptExternalLinksV1Schema,
    PromptFoldersV1Schema,
    PromptInvocationsV1Schema,
    PromptRegistrySourcesV1Schema,
    PromptStacksV1Schema,
    defineSettingDefinitions,
} from '@piggercode/protocol';
import { z } from 'zod';

export const ContextSelectionEntrySchema = z.object({
    machineId: z.string().nullable().optional(),
    workspacePath: z.string().nullable().optional(),
});

export const ContextSelectionsV1Schema = z.object({
    v: z.literal(1),
    selectionsByKey: z.record(z.string(), ContextSelectionEntrySchema).default({}),
});

export const ACCOUNT_PROMPT_LIBRARY_SETTING_DEFINITIONS = defineSettingDefinitions({
    promptStacksV1: {
        schema: PromptStacksV1Schema.default({ v: 1, surfaces: { coding: [], voice: [], profilesById: {} } }),
        default: { v: 1, surfaces: { coding: [], voice: [], profilesById: {} } },
        description: 'Prompt stacks for coding/voice surfaces and per-profile overrides',
        storageScope: 'account',
    },
    promptFoldersV1: {
        schema: PromptFoldersV1Schema.default({ v: 1, folders: [] }),
        default: { v: 1, folders: [] },
        description: 'Named prompt library folders for organizing prompts and skills',
        storageScope: 'account',
    },
    promptInvocationsV1: {
        schema: PromptInvocationsV1Schema.default({ v: 1, entries: [] }),
        default: { v: 1, entries: [] },
        description: 'Prompt template invocations (slash tokens mapped to prompt docs)',
        storageScope: 'account',
    },
    promptExternalLinksV1: {
        schema: PromptExternalLinksV1Schema.default({ v: 1, links: [] }),
        default: { v: 1, links: [] },
        description: 'Stored external prompt asset links for drift-safe exports',
        storageScope: 'account',
    },
    promptRegistrySourcesV1: {
        schema: PromptRegistrySourcesV1Schema.default({ v: 1, sources: [] }),
        default: { v: 1, sources: [] },
        description: 'User-configured prompt registry sources (git / marketplace connectors)',
        storageScope: 'account',
    },
    contextSelectionsV1: {
        schema: ContextSelectionsV1Schema.default({ v: 1, selectionsByKey: {} }),
        default: { v: 1, selectionsByKey: {} },
        description: 'Reusable machine/workspace context selections keyed by screen/domain',
        storageScope: 'account',
    },
});
