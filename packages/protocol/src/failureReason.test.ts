import { describe, expect, it } from 'vitest';

import { readFailureReason } from './failureReason.js';

describe('readFailureReason', () => {
  it('reads the reason of an answer, with the names its sentence uses and no others', () => {
    expect(readFailureReason({
      success: false,
      error: 'EACCES: permission denied, open /etc/shadow',
      failureReason: { code: 'access_denied' },
    })).toEqual({ code: 'access_denied' });
    expect(readFailureReason({
      ok: false,
      failureReason: {
        code: 'shared_folder_unavailable',
        params: { path: '~/code', computer: 'laptop', internal: '/home/me/.piggercode' },
      },
    })).toEqual({ code: 'shared_folder_unavailable', params: { path: '~/code', computer: 'laptop' } });
  });

  it('reads the reason a session start was refused for, which that answer keeps in its detail', () => {
    const refusal = {
      type: 'error',
      errorCode: 'SPAWN_VALIDATION_FAILED',
      errorMessage: 'Update PiggerCode on: laptop',
      errorDetail: { kind: 'failure_reason', failureReason: { code: 'subscription_machines_outdated', params: { machines: 'laptop' } } },
    };
    expect(readFailureReason(refusal)).toEqual({ code: 'subscription_machines_outdated', params: { machines: 'laptop' } });
    expect(readFailureReason({ ...refusal, errorDetail: { kind: 'terminal_host_unavailable', host: 'herdr' } })).toBeNull();
  });

  it('leaves an answer to its own words when it has no reason this version can say', () => {
    for (const failureReason of [
      undefined,
      null,
      'access_denied',
      { code: 'added_by_a_newer_version' },
      { code: 'toString' },
      // A sentence without the name it needs would be wrong.
      { code: 'shared_folder_unavailable' },
      { code: 'shared_folder_unavailable', params: { path: '~/code', computer: '' } },
    ]) {
      expect(readFailureReason({ error: 'Something failed', failureReason })).toBeNull();
    }
    expect(readFailureReason('Something failed')).toBeNull();
    expect(readFailureReason(null)).toBeNull();
  });
});
