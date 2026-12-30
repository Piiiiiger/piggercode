import { describe, expect, it } from 'vitest';
import {
  AIBackendProfileSchema,
  DEFAULT_BUILT_IN_BACKEND_PROFILES,
  SavedSecretSchema,
  getBuiltInBackendProfile,
  getRequiredConfigEnvVarNames,
  getMissingRequiredConfigEnvVarNames,
  getProfileEnvironmentVariables,
  getRequiredSecretEnvVarNames,
  isProfileCompatibleWithBackendTarget,
  isProfileCompatibleWithAgent,
  resolveBackendProfile,
} from './index.js';

describe('profiles (protocol)', () => {
  it('exports backend profile helpers from index', () => {
    expect({
      AIBackendProfileSchema,
      SavedSecretSchema,
      getBuiltInBackendProfile,
      resolveBackendProfile,
      isProfileCompatibleWithBackendTarget,
      isProfileCompatibleWithAgent,
      getRequiredSecretEnvVarNames,
      getRequiredConfigEnvVarNames,
      getMissingRequiredConfigEnvVarNames,
      getProfileEnvironmentVariables,
    }).toMatchObject({
      AIBackendProfileSchema: expect.anything(),
      SavedSecretSchema: expect.anything(),
      getBuiltInBackendProfile: expect.any(Function),
      resolveBackendProfile: expect.any(Function),
      isProfileCompatibleWithBackendTarget: expect.any(Function),
      isProfileCompatibleWithAgent: expect.any(Function),
      getRequiredSecretEnvVarNames: expect.any(Function),
      getRequiredConfigEnvVarNames: expect.any(Function),
      getMissingRequiredConfigEnvVarNames: expect.any(Function),
      getProfileEnvironmentVariables: expect.any(Function),
    });
  });

  it('resolves built-in profiles by id', () => {
    const result = resolveBackendProfile({ query: 'codex', customProfiles: [] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.profile.id).toBe('codex');
    expect(result.profile.isBuiltIn).toBe(true);
  });

  it('offers no third-party address of its own any more, and keeps a user\'s own profile of that name', () => {
    expect(DEFAULT_BUILT_IN_BACKEND_PROFILES.map((profile) => profile.id)).toEqual(['anthropic', 'codex']);
    expect(resolveBackendProfile({ query: 'deepseek', customProfiles: [] })).toMatchObject({ ok: false, reason: 'not_found' });

    const own = AIBackendProfileSchema.parse({ id: 'deepseek', name: 'DeepSeek', isBuiltIn: false });
    expect(resolveBackendProfile({ query: 'deepseek', customProfiles: [own] })).toMatchObject({ ok: true, profile: { id: 'deepseek' } });
  });

  it('defaults profiles to enabled unless explicitly disabled', () => {
    const enabledByDefault = AIBackendProfileSchema.parse({
      id: 'work',
      name: 'Work',
      environmentVariables: [],
      envVarRequirements: [],
      isBuiltIn: false,
      createdAt: 0,
      updatedAt: 0,
      version: '1.0.0',
    });
    const disabledByDefault = AIBackendProfileSchema.parse({
      id: 'long-tail',
      name: 'Long Tail',
      defaultEnabled: false,
      environmentVariables: [],
      envVarRequirements: [],
      isBuiltIn: true,
      createdAt: 0,
      updatedAt: 0,
      version: '1.0.0',
    });

    expect(enabledByDefault.defaultEnabled).toBe(true);
    expect(disabledByDefault.defaultEnabled).toBe(false);
  });

  it('resolves custom profiles by id', () => {
    const customProfiles = [
      {
        id: 'work',
        name: 'Work',
        environmentVariables: [],
        envVarRequirements: [],
        isBuiltIn: false,
        createdAt: 0,
        updatedAt: 0,
        version: '1.0.0',
      },
    ];

    const result = resolveBackendProfile({ query: 'work', customProfiles });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.profile.id).toBe('work');
    expect(result.profile.isBuiltIn).toBe(false);
  });

  it('resolves profiles by name (case-insensitive)', () => {
    const customProfiles = [
      {
        id: 'p1',
        name: 'My Work',
        environmentVariables: [],
        envVarRequirements: [],
        isBuiltIn: false,
        createdAt: 0,
        updatedAt: 0,
        version: '1.0.0',
      },
    ];

    const result = resolveBackendProfile({ query: 'my work', customProfiles });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.profile.id).toBe('p1');
  });

  it('fails with an actionable ambiguity result when multiple names match', () => {
    const customProfiles = [
      {
        id: 'p1',
        name: 'Same Name',
        environmentVariables: [],
        envVarRequirements: [],
        isBuiltIn: false,
        createdAt: 0,
        updatedAt: 0,
        version: '1.0.0',
      },
      {
        id: 'p2',
        name: 'same name',
        environmentVariables: [],
        envVarRequirements: [],
        isBuiltIn: false,
        createdAt: 0,
        updatedAt: 0,
        version: '1.0.0',
      },
    ];

    const result = resolveBackendProfile({ query: 'same name', customProfiles });
    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.reason).toBe('ambiguous_name');
    expect(result.candidates.map((c) => c.id)).toEqual(expect.arrayContaining(['p1', 'p2']));
  });

  it('returns required env var names (secret vs config)', async () => {
    const { getRequiredSecretEnvVarNames, getRequiredConfigEnvVarNames, getMissingRequiredConfigEnvVarNames } = await import('./index.js');

    const profile = {
      id: 'p1',
      name: 'Reqs',
      environmentVariables: [],
      envVarRequirements: [
        { name: 'OPENAI_API_KEY', kind: 'secret', required: true },
        { name: 'OPTIONAL_TOKEN', kind: 'secret', required: false },
        { name: 'GOOGLE_CLOUD_PROJECT', kind: 'config', required: true },
      ],
      isBuiltIn: false,
      createdAt: 0,
      updatedAt: 0,
      version: '1.0.0',
    };

    expect(getRequiredSecretEnvVarNames(profile)).toEqual(['OPENAI_API_KEY']);
    expect(getRequiredConfigEnvVarNames(profile)).toEqual(['GOOGLE_CLOUD_PROJECT']);
    expect(getMissingRequiredConfigEnvVarNames(profile, { GOOGLE_CLOUD_PROJECT: false })).toEqual(['GOOGLE_CLOUD_PROJECT']);
    expect(getMissingRequiredConfigEnvVarNames(profile, { GOOGLE_CLOUD_PROJECT: true })).toEqual([]);
  });

  describe('codingPromptBehaviorV1 override', () => {
    it('(RED) accepts profile with codingPromptBehaviorV1: { responseOptions: "disabled" } and keeps that value', () => {
      const result = AIBackendProfileSchema.safeParse({
        id: 'test-profile',
        name: 'Test Profile',
        environmentVariables: [],
        envVarRequirements: [],
        isBuiltIn: false,
        createdAt: 0,
        updatedAt: 0,
        version: '1.0.0',
        codingPromptBehaviorV1: { responseOptions: 'disabled' as const },
      });

      // This should FAIL currently because codingPromptBehaviorV1 is not in the schema
      expect(result.success).toBe(true);
      if (result.success) {
        // Override includes v=1 from default, plus the set field
        expect(result.data.codingPromptBehaviorV1).toEqual({ v: 1, responseOptions: 'disabled' });
      }
    });

    it('(RED) profile WITHOUT codingPromptBehaviorV1 still parses (regression guard)', () => {
      const result = AIBackendProfileSchema.safeParse({
        id: 'test-profile-2',
        name: 'Test Profile 2',
        environmentVariables: [],
        envVarRequirements: [],
        isBuiltIn: false,
        createdAt: 0,
        updatedAt: 0,
        version: '1.0.0',
      });

      expect(result.success).toBe(true);
      if (result.success) {
        // Should not have codingPromptBehaviorV1 field when omitted
        expect('codingPromptBehaviorV1' in result.data).toBe(false);
      }
    });

    it('(RED) malformed codingPromptBehaviorV1 drops override but keeps profile', () => {
      const result = AIBackendProfileSchema.safeParse({
        id: 'test-profile-3',
        name: 'Test Profile 3',
        environmentVariables: [],
        envVarRequirements: [],
        isBuiltIn: false,
        createdAt: 0,
        updatedAt: 0,
        version: '1.0.0',
        codingPromptBehaviorV1: { sessionTitleUpdates: 'bogus' as any },
      });

      // This should FAIL currently because the schema doesn't exist or doesn't have .catch({})
      expect(result.success).toBe(true);
      if (result.success) {
        // Override becomes minimal with v=1 only, effectively dropping malformed fields
        expect(result.data.codingPromptBehaviorV1).toEqual({ v: 1 });
      }
    });
  });
});
