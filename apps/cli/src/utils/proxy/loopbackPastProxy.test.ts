import { expect, it } from 'vitest';

import { loopbackPastProxy } from './loopbackPastProxy';

it('adds this computer to the addresses a program asks without the proxy, and keeps the others', () => {
  const only = { NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' };
  expect(loopbackPastProxy({})).toEqual(only);
  expect(loopbackPastProxy({ NO_PROXY: ' ', no_proxy: '' })).toEqual(only);
  // Programs differ in which of the two names they read, so a name nobody set must not hide the other's addresses.
  expect(loopbackPastProxy({ no_proxy: 'corp.example' })).toEqual({ NO_PROXY: 'corp.example,127.0.0.1', no_proxy: 'corp.example,127.0.0.1' });
  expect(loopbackPastProxy({ NO_PROXY: 'a.example,b.example', no_proxy: 'c.example' }))
    .toEqual({ NO_PROXY: 'a.example,b.example,127.0.0.1', no_proxy: 'c.example,127.0.0.1' });
  // “Everything” is understood only on its own.
  expect(loopbackPastProxy({ NO_PROXY: '*' })).toEqual({ NO_PROXY: '*', no_proxy: '*' });
});
