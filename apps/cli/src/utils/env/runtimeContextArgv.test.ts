import { describe, expect, it } from 'vitest';

import { parseRuntimeContextPrefixArgs } from './runtimeContextArgv';

describe('runtime context credential boundary', () => {
  it('rejects URL credentials on input with a sanitized diagnostic', () => {
    const payload = Buffer.from(JSON.stringify({
      PIGGERCODE_WEBAPP_URL: 'https://sentinel-user:sentinel-password@web.example.test',
    })).toString('base64url');
    let failure: unknown;
    try {
      parseRuntimeContextPrefixArgs(['--runtime-context', payload, 'resume', 'session-sentinel']);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(Error);
    expect(String(failure)).toBe('Error: Invalid --runtime-context payload');
    expect(String(failure)).not.toContain('sentinel-password');
    expect(String(failure)).not.toContain(payload);
  });
});
