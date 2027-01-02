import { describe, expect, it, vi } from 'vitest';

import {
  parseConnectedServicesLaunchAuth,
  resolveConnectedServicesLaunchAuth,
  resolveConnectedServicesLaunchAuthWithInventory,
} from './connectedServicesLaunchAuth';

const codexInventory = {
  items: [{
    serviceId: 'openai-codex',
    profiles: [{ profileId: 'work', status: 'connected' }],
    accountGroups: [{ groupId: 'team' }],
  }],
};

describe('connectedServicesLaunchAuth', () => {
  it('parses the canonical shorthand without leaking CLI syntax downstream', () => {
    expect(parseConnectedServicesLaunchAuth('default')).toEqual({ kind: 'default' });
    // The machine's own CLI login is no longer a launch choice.
    expect(() => parseConnectedServicesLaunchAuth('native')).toThrow('is no longer used');
    expect(parseConnectedServicesLaunchAuth('cs:team')).toEqual({
      kind: 'connected',
      id: 'team',
      selection: null,
      serviceId: null,
    });
    expect(parseConnectedServicesLaunchAuth('cs:group:team')).toEqual({
      kind: 'connected',
      id: 'team',
      selection: 'group',
      serviceId: null,
    });
    expect(parseConnectedServicesLaunchAuth('cs:openai-codex:profile:work')).toEqual({
      kind: 'connected',
      id: 'work',
      selection: 'profile',
      serviceId: 'openai-codex',
    });
  });

  it('resolves an exact unqualified inventory id to the existing bindings schema', () => {
    expect(resolveConnectedServicesLaunchAuth({
      intent: parseConnectedServicesLaunchAuth('cs:team'),
      supportedServiceIds: ['openai-codex'],
      inventory: codexInventory,
    })).toEqual({
      v: 1,
      bindingsByServiceId: {
        'openai-codex': {
          source: 'connected',
          selection: 'group',
          groupId: 'team',
        },
      },
    });
  });

  it('names the services it does not use only where every released version knows them', () => {
    expect(resolveConnectedServicesLaunchAuth({
      intent: parseConnectedServicesLaunchAuth('cs:work'),
      supportedServiceIds: ['claude-subscription', 'anthropic', 'anthropic-compatible'],
      inventory: { items: [{ serviceId: 'anthropic', profiles: [{ profileId: 'work', status: 'connected' }] }] },
    })?.bindingsByServiceId).toEqual({
      'claude-subscription': { source: 'native' },
      anthropic: { source: 'connected', selection: 'profile', profileId: 'work' },
    });
  });

  it('fails closed when an unqualified id is ambiguous', () => {
    expect(() => resolveConnectedServicesLaunchAuth({
      intent: parseConnectedServicesLaunchAuth('cs:same'),
      supportedServiceIds: ['openai-codex'],
      inventory: {
        items: [{
          serviceId: 'openai-codex',
          profiles: [{ profileId: 'same', status: 'connected' }],
          accountGroups: [{ groupId: 'same' }],
        }],
      },
    })).toThrow('choose cs:openai-codex:profile:same, cs:openai-codex:group:same');
  });

  it('reports the exact unavailable selector without launching or guessing', () => {
    expect(() => resolveConnectedServicesLaunchAuth({
      intent: parseConnectedServicesLaunchAuth('cs:missing'),
      supportedServiceIds: ['openai-codex'],
      inventory: codexInventory,
    })).toThrow('"cs:missing"');
  });

  it('takes an account whose last renewal failed, which the launch renews, but not one that needs a new sign-in', () => {
    const launch = (status: string) => resolveConnectedServicesLaunchAuth({
      intent: parseConnectedServicesLaunchAuth('cs:work'),
      supportedServiceIds: ['openai-codex'],
      inventory: { items: [{ serviceId: 'openai-codex', profiles: [{ profileId: 'work', status }] }] },
    });

    expect(launch('refresh_failed_retryable')?.bindingsByServiceId).toMatchObject({
      'openai-codex': { source: 'connected', selection: 'profile', profileId: 'work' },
    });
    expect(() => launch('needs_reauth')).toThrow('No usable account');
  });

  it('consults the canonical inventory only for an explicit connected selector', async () => {
    const listInventory = vi.fn(async () => codexInventory);

    await expect(resolveConnectedServicesLaunchAuthWithInventory({
      intent: parseConnectedServicesLaunchAuth('cs:team'),
      supportedServiceIds: ['openai-codex'],
      listInventory,
    })).resolves.toEqual({
      v: 1,
      bindingsByServiceId: {
        'openai-codex': {
          source: 'connected',
          selection: 'group',
          groupId: 'team',
        },
      },
    });
    expect(listInventory).toHaveBeenCalledTimes(1);

    listInventory.mockClear();
    await resolveConnectedServicesLaunchAuthWithInventory({
      intent: parseConnectedServicesLaunchAuth('default'),
      supportedServiceIds: ['openai-codex'],
      listInventory,
    });
    expect(listInventory).not.toHaveBeenCalled();
  });
});
