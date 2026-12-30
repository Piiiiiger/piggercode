import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { ConnectedServiceIdSchema, type ConnectedServiceId } from './connectedServiceBindings';
import {
  RELEASED_CONNECTED_SERVICE_IDS,
  buildUnusedConnectedServiceBindings,
  supportsConnectedServiceOperation,
} from './connectedServiceReaderSupport';

/** The bindings as CLI 0.3.88 and app 0.4.5 read them: one name outside this list, and all of it is refused. */
const bindingsUpTo0388 = z.object({
  v: z.literal(1),
  bindingsByServiceId: z.partialRecord(
    z.enum(['openai-codex', 'openai', 'anthropic', 'claude-subscription', 'github']),
    z.object({ source: z.enum(['native', 'connected']) }).loose(),
  ),
}).strict();

describe('buildUnusedConnectedServiceBindings', () => {
  it('names an unused service only when released readers know it', () => {
    const unused = buildUnusedConnectedServiceBindings(ConnectedServiceIdSchema.options);
    expect(Object.keys(unused).sort()).toEqual([...RELEASED_CONNECTED_SERVICE_IDS].sort());
    expect(bindingsUpTo0388.safeParse({ v: 1, bindingsByServiceId: unused }).success).toBe(true);
  });
});

describe('a service that released relays do not know', () => {
  const serviceId: ConnectedServiceId = 'anthropic-compatible';

  it('is not offered until the relay says that it stores it', () => {
    const relay = (supportedServiceIds: readonly string[]) => ({ capabilities: { connectedServices: { supportedServiceIds } } });
    expect(supportsConnectedServiceOperation(relay(RELEASED_CONNECTED_SERVICE_IDS), serviceId)).toBe(false);
    expect(supportsConnectedServiceOperation(relay(ConnectedServiceIdSchema.options), serviceId)).toBe(true);
    expect(supportsConnectedServiceOperation(relay(RELEASED_CONNECTED_SERVICE_IDS), 'anthropic')).toBe(true);
  });
});
