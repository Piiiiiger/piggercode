import { describe, expect, it } from 'vitest';

import { resolveConnectTargetServiceIds } from './resolveConnectTargetServiceIds';

describe('resolveConnectTargetServiceIds', () => {
  it('maps GitHub connected accounts to the GitHub service id', () => {
    expect(resolveConnectTargetServiceIds('github')).toEqual(['github']);
  });

  it('names only the services the command can connect: a third-party account needs an address, which the app asks for', () => {
    expect(resolveConnectTargetServiceIds('claude')).toEqual(['claude-subscription', 'anthropic']);
  });

  it('returns no service ids for unknown targets', () => {
    expect(resolveConnectTargetServiceIds('unknown-target')).toEqual([]);
  });
});
