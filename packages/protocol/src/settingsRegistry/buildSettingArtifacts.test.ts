import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';

import { buildSettingArtifacts } from './buildSettingArtifacts.js';
import { defineSettingDefinitions, type SettingDefinitionMap } from './settingDefinition.js';

describe('buildSettingArtifacts', () => {
  it('derives the schema shape and the defaults from one definition map', () => {
    const definitions = {
      useMachinePickerSearch: {
        schema: z.boolean(),
        default: false,
        description: 'Search in the machine picker',
        storageScope: 'account',
      },
      sessionListDensity: {
        schema: z.enum(['detailed', 'cozy', 'narrow']),
        default: 'cozy',
        description: 'Session list density',
        storageScope: 'account',
      },
      debugNotes: {
        schema: z.string(),
        default: '',
        description: 'Internal notes',
        storageScope: 'account',
      },
    } satisfies SettingDefinitionMap;

    const artifacts = buildSettingArtifacts(definitions);

    expect(Object.keys(artifacts.shape)).toEqual(['useMachinePickerSearch', 'sessionListDensity', 'debugNotes']);
    expect(artifacts.defaults).toEqual({
      useMachinePickerSearch: false,
      sessionListDensity: 'cozy',
      debugNotes: '',
    });
  });

  it('rejects defaults that do not satisfy the declared schema', () => {
    expect(() =>
      buildSettingArtifacts({
        badSetting: {
          schema: z.number().int(),
          default: 'not-a-number',
          description: 'Invalid default',
          storageScope: 'account',
        },
      } as unknown as SettingDefinitionMap),
    ).toThrow(/badSetting/);
  });

  it('preserves schema-derived value types when merging already-normalized definition maps', () => {
    const profileDefinitions = defineSettingDefinitions({
      profiles: {
        schema: z.array(z.object({ id: z.string(), name: z.string() })),
        default: [],
        description: 'Profiles',
        storageScope: 'account',
      },
    });
    const serverSelectionDefinitions = defineSettingDefinitions({
      serverSelectionGroups: {
        schema: z.array(z.object({
          id: z.string(),
          name: z.string(),
          serverIds: z.array(z.string()),
          presentation: z.enum(['grouped', 'flat-with-badge']),
        })),
        default: [],
        description: 'Saved server selection groups',
        storageScope: 'account',
      },
    });

    const mergedDefinitions = defineSettingDefinitions({
      ...profileDefinitions,
      ...serverSelectionDefinitions,
    });
    const artifacts = buildSettingArtifacts(mergedDefinitions);

    expectTypeOf(artifacts.defaults.profiles).toEqualTypeOf<Array<{ id: string; name: string }>>();
    expectTypeOf(artifacts.defaults.serverSelectionGroups).toEqualTypeOf<Array<{
      id: string;
      name: string;
      serverIds: string[];
      presentation: 'grouped' | 'flat-with-badge';
    }>>();
    expect(artifacts.defaults.profiles).toEqual([]);
    expect(artifacts.defaults.serverSelectionGroups).toEqual([]);
  });
});
