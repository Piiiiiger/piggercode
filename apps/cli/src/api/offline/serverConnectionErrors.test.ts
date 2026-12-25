import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HttpStatusError, isAuthenticationError, isAuthenticationStatus } from '@/api/client/httpStatusError';

import { connectionState, isNetworkError, readNormalizedErrorCode } from './serverConnectionErrors';

describe('what a failed relay request means', () => {
  it('treats 401 and 403 as terminal authentication statuses', () => {
    expect(isAuthenticationStatus(401)).toBe(true);
    expect(isAuthenticationStatus(403)).toBe(true);
    expect(isAuthenticationStatus(404)).toBe(false);
    expect(isAuthenticationStatus(null)).toBe(false);
  });

  it('treats HttpStatusError and axios-like errors consistently', () => {
    expect(isAuthenticationError(new HttpStatusError(401, 'expired token'))).toBe(true);
    expect(isAuthenticationError({ response: { status: 403 } })).toBe(true);
    expect(isAuthenticationError({ response: { status: 500 } })).toBe(false);
  });

  it('trims and uppercases transport error codes', () => {
    expect(readNormalizedErrorCode({ code: ' etimedout ' })).toBe('ETIMEDOUT');
    expect(readNormalizedErrorCode({ code: 'ECONNRESET' })).toBe('ECONNRESET');
    expect(readNormalizedErrorCode(new Error('missing code'))).toBe(null);
  });

  it('knows a relay that cannot be reached from one that refuses', () => {
    for (const code of ['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNABORTED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH']) {
      expect(isNetworkError(code)).toBe(true);
    }
    for (const code of ['UNAUTHORIZED', 'EACCES', 'ENOENT', '', undefined]) expect(isNetworkError(code)).toBe(false);
  });
});

describe('telling the user that the relay is unreachable', () => {
  beforeEach(() => connectionState.reset());
  afterEach(() => vi.restoreAllMocks());

  it('says it once until the relay is back', () => {
    const printed = vi.spyOn(console, 'log').mockImplementation(() => {});

    connectionState.fail({ operation: 'Session creation', errorCode: 'ECONNREFUSED', url: 'http://relay.test' });
    connectionState.fail({ operation: 'Machine registration', errorCode: 'ECONNREFUSED' });
    expect(printed).toHaveBeenCalledOnce();
    expect(printed).toHaveBeenCalledWith(expect.stringMatching(
      /server unreachable: Session creation failed: ECONNREFUSED - .* at http:\/\/relay\.test/,
    ));

    connectionState.recover();
    connectionState.fail({ operation: 'Session creation', errorCode: '404' });
    expect(printed).toHaveBeenCalledTimes(2);
  });

  it('does not throw when console output hits EPIPE', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {
      throw Object.assign(new Error('broken pipe'), { code: 'EPIPE' });
    });

    expect(() => connectionState.fail({ operation: 'Session creation' })).not.toThrow();
  });
});
