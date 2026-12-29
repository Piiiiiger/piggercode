import { describe, expect, it } from 'vitest';

import { buildServerUrlReachabilityHintLines } from './serverUrlReachabilityHint';

describe('buildServerUrlReachabilityHintLines', () => {
  it('names the tunnel that opens a loopback relay from another computer', () => {
    expect(buildServerUrlReachabilityHintLines('http://127.0.0.1:3005').join('\n')).toContain('ssh -L 3005:127.0.0.1:3005 ');
    expect(buildServerUrlReachabilityHintLines('http://[::1]:4000').join('\n')).toContain('ssh -L 4000:[::1]:4000 ');
  });

  it('has nothing to say about an address other devices can use', () => {
    expect(buildServerUrlReachabilityHintLines('https://relay.example.com')).toEqual([]);
  });
});
