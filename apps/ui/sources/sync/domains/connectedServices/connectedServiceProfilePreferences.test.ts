import {
  buildConnectedServicesDefaultAuthSettingsPatch,
  readConnectedServicesDefaultAuthSettings,
} from '@piggercode/protocol';
import { describe, expect, it } from 'vitest';

import {
  connectedServiceProfileKey,
  pruneConnectedServiceProfilePreferencesForDeletedProfile,
  resolveConnectedServiceDefaultProfileId,
  resolveConnectedServiceProfileLabel,
  resolveConnectedServiceProfilePriority,
  setConnectedServiceProfileLabelInRecord,
  setConnectedServiceProfilePriorityInRecord,
} from './connectedServiceProfilePreferences';

describe('connectedServiceProfilePreferences', () => {
  it('builds a stable profile key', () => {
    expect(connectedServiceProfileKey({ serviceId: 'anthropic', profileId: 'work' })).toBe('anthropic/work');
  });

  it('escapes profile key segments to avoid collisions', () => {
    expect(connectedServiceProfileKey({ serviceId: 'anthropic', profileId: 'work/team' })).toBe('anthropic/work%2Fteam');
  });

  it('resolves a profile label by key (trimmed)', () => {
    const label = resolveConnectedServiceProfileLabel({
      labelsByKey: { 'anthropic/work': ' Work Account ' },
      serviceId: 'anthropic',
      profileId: 'work',
    });
    expect(label).toBe('Work Account');
  });

  it('resolves legacy profile label keys when stored without escaping', () => {
    const label = resolveConnectedServiceProfileLabel({
      labelsByKey: { 'anthropic/work/team': 'Legacy Account' },
      serviceId: 'anthropic',
      profileId: 'work/team',
    });
    expect(label).toBe('Legacy Account');
  });

  it('replaces and clears a label, also one stored without escaping', () => {
    const labelsByKey = { 'anthropic/work/team': 'Legacy', 'anthropic/personal': 'Personal' };
    const target = { labelsByKey, serviceId: 'anthropic', profileId: 'work/team' };
    expect(setConnectedServiceProfileLabelInRecord({ ...target, label: ' New ' }))
      .toEqual({ 'anthropic/work%2Fteam': 'New', 'anthropic/personal': 'Personal' });
    expect(setConnectedServiceProfileLabelInRecord({ ...target, label: '' })).toEqual({ 'anthropic/personal': 'Personal' });
  });

  it('returns null when a profile label is missing', () => {
    const label = resolveConnectedServiceProfileLabel({
      labelsByKey: {},
      serviceId: 'anthropic',
      profileId: 'work',
    });
    expect(label).toBeNull();
  });

  it('picks the default profile when it is connected', () => {
    const selected = resolveConnectedServiceDefaultProfileId({
      serviceId: 'anthropic',
      connectedProfileIds: ['personal', 'work'],
      defaultProfileByServiceId: { anthropic: 'work' },
    });
    expect(selected).toBe('work');
  });

  it('falls back to the first connected profile when the default is unavailable', () => {
    const selected = resolveConnectedServiceDefaultProfileId({
      serviceId: 'anthropic',
      connectedProfileIds: ['personal', 'work'],
      defaultProfileByServiceId: { anthropic: 'missing' },
    });
    expect(selected).toBe('personal');
  });

  it('takes a deleted account away as the default of its agent, and no other default with it', () => {
    const account = { source: 'connected', selection: 'profile', profileId: 'a' } as const;
    const codex = { v: 1, bindingsByServiceId: { 'openai-codex': account } } as const;
    const defaultAuthSettings = buildConnectedServicesDefaultAuthSettingsPatch({
      v: 1,
      bindingsByAgentId: { claude: { v: 1, bindingsByServiceId: { 'anthropic-compatible': account } }, codex },
    });
    const afterDeleting = (serviceId: string) => pruneConnectedServiceProfilePreferencesForDeletedProfile({
      serviceId,
      profileId: 'a',
      connectedServicesDefaultProfileByServiceId: {},
      connectedServicesProfileLabelByKey: {},
      defaultAuthSettings,
    });
    expect(readConnectedServicesDefaultAuthSettings(afterDeleting('anthropic-compatible')).bindingsByAgentId).toEqual({ codex });
    expect(afterDeleting('github')).not.toHaveProperty('connectedServicesDefaultAuthByAgentIdV1');
  });

  it('removes deleted profile labels, legacy labels, priorities, and matching defaults without touching other profiles', () => {
    const next = pruneConnectedServiceProfilePreferencesForDeletedProfile({
      serviceId: 'anthropic',
      profileId: 'work/team',
      connectedServicesDefaultProfileByServiceId: {
        anthropic: 'work/team',
        'openai-codex': 'happier',
      },
      connectedServicesProfileLabelByKey: {
        'anthropic/work%2Fteam': 'Work Team',
        'anthropic/work/team': 'Legacy Work Team',
        'anthropic/personal': 'Personal',
      },
      connectedServicesProfilePriorityByKey: {
        'anthropic/work%2Fteam': 5,
        'anthropic/work/team': 3,
        'anthropic/personal': -1,
      },
    });

    expect(next).toEqual({
      connectedServicesDefaultProfileByServiceId: {
        'openai-codex': 'happier',
      },
      connectedServicesProfileLabelByKey: {
        'anthropic/personal': 'Personal',
      },
      connectedServicesProfilePriorityByKey: {
        'anthropic/personal': -1,
      },
    });

    expect(
      resolveConnectedServiceProfilePriority({
        prioritiesByKey: setConnectedServiceProfilePriorityInRecord({
          prioritiesByKey: next.connectedServicesProfilePriorityByKey,
          serviceId: 'anthropic',
          profileId: 'personal',
          priority: 8,
        }),
        serviceId: 'anthropic',
        profileId: 'personal',
      }),
    ).toBe(8);
  });
});
