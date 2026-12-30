import { describe, expect, it } from 'vitest';

import { classifyIpLiteral } from './ipLiteralScope';

describe('classifyIpLiteral', () => {
  it.each([
    ['127.0.0.1', 'loopback'],
    ['127.9.9.9', 'loopback'],
    ['[::1]', 'loopback'],
    ['0:0:0:0:0:0:0:1', 'loopback'],
    ['::ffff:127.0.0.1', 'loopback'],
    ['10.1.2.3', 'private'],
    ['172.16.0.1', 'private'],
    ['172.31.255.255', 'private'],
    ['192.168.1.5', 'private'],
    ['[::ffff:c0a8:105]', 'private'],
    ['fd00::1', 'private'],
    ['fc00::1', 'private'],
    ['169.254.10.1', 'link_local'],
    ['fe80::1%en0', 'link_local'],
    ['febf::1', 'link_local'],
    ['100.64.0.1', 'shared'],
    ['0.0.0.0', 'unspecified'],
    ['::', 'unspecified'],
  ] as const)('%s belongs to %s', (host, scope) => {
    expect(classifyIpLiteral(host)).toBe(scope);
  });

  it.each([
    '8.8.8.8', '172.32.0.1', '100.128.0.1', '192.169.0.1', '[2606:4700:4700::1111]', '::ffff:8.8.8.8', 'fec0::1',
    // These only look like a private range: the first group is 0xfc, not 0xfc00.
    'fc::1', 'fd::1', 'fe8::1',
  ])('%s is public', (host) => {
    expect(classifyIpLiteral(host)).toBe('public');
  });

  it.each(['', 'localhost', 'gateway', 'example.com', '10.0.0', '10.0.0.999', '1::2::3', '12345::1', '::1.2.3', '10.0.0.1.example.com'])(
    '%j is no IP address',
    (host) => {
      expect(classifyIpLiteral(host)).toBeNull();
    },
  );
});
