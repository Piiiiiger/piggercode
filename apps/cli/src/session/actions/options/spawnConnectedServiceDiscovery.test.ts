import { AccountProfileResponseSchema, accountSettingsParse } from '@piggercode/protocol';
import { describe, expect, it } from 'vitest';

import { listSpawnConnectedServiceItems } from './spawnConnectedServiceDiscovery';

describe('listSpawnConnectedServiceItems', () => {
  it('names as the default an account whose last renewal failed, but not one that needs a new sign-in', () => {
    const defaultWith = (status: string) => listSpawnConnectedServiceItems({
      accountSettings: accountSettingsParse({}),
      accountProfile: AccountProfileResponseSchema.parse({
        id: 'account-1',
        timestamp: 1,
        connectedServicesV2: [{ serviceId: 'claude-subscription', profiles: [{ profileId: 'work', status }] }],
      }),
      agentId: 'claude',
      connectedServicesFeatureEnabled: true,
      accountGroupsFeatureEnabled: false,
    }).items.find((item) => item.serviceId === 'claude-subscription')?.defaultProfileId;

    expect(defaultWith('refresh_failed_retryable')).toBe('work');
    expect(defaultWith('needs_reauth')).toBeUndefined();
  });
});
