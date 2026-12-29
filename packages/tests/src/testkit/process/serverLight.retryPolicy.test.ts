import { afterEach, describe, expect, it } from 'vitest';
import { type Server } from 'node:net';

import {
  shouldRetryServerStart,
  shouldSkipServerGenerateProviders,
  shouldSkipServerSharedDepsBuild,
} from './serverLight';

describe('providers: server-light retry policy', () => {
  let busy: Server | null = null;

  afterEach(async () => {
    if (!busy) return;
    await new Promise<void>((resolve) => busy!.close(() => resolve()));
    busy = null;
  });

  it('retries only on known address-in-use signals', () => {
    expect(shouldRetryServerStart({
      attempt: 1,
      maxAttempts: 5,
      preflightPortAvailable: false,
      error: new Error('anything'),
    })).toBe(true);

    expect(shouldRetryServerStart({
      attempt: 1,
      maxAttempts: 5,
      preflightPortAvailable: true,
      error: { code: 'EADDRINUSE' },
    })).toBe(true);

    expect(shouldRetryServerStart({
      attempt: 5,
      maxAttempts: 5,
      preflightPortAvailable: false,
      error: { code: 'EADDRINUSE' },
    })).toBe(false);

    expect(shouldRetryServerStart({
      attempt: 1,
      maxAttempts: 5,
      preflightPortAvailable: true,
      error: new Error('other error'),
    })).toBe(false);
  });

  it('supports explicit server generate skip flags in worker env', () => {
    expect(shouldSkipServerGenerateProviders({})).toBe(false);
    expect(shouldSkipServerGenerateProviders({ PIGGERCODE_E2E_PROVIDER_SKIP_SERVER_GENERATE: '1' })).toBe(true);
    expect(shouldSkipServerGenerateProviders({ HAPPY_E2E_PROVIDER_SKIP_SERVER_GENERATE: 'yes' })).toBe(true);
  });

  it('supports explicit shared-deps build skip flags in worker env', () => {
    expect(shouldSkipServerSharedDepsBuild({})).toBe(false);
    expect(shouldSkipServerSharedDepsBuild({ PIGGERCODE_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD: '1' })).toBe(true);
    expect(shouldSkipServerSharedDepsBuild({ HAPPY_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD: 'yes' })).toBe(true);
  });
});
