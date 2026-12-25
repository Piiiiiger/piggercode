import { describe, expect, it } from 'vitest';

import {
  PIGGERCODE_SESSION_ID_ENV_KEY,
  readCurrentHappierSessionIdFromEnv,
} from './currentSessionIdEnv';

describe('currentSessionIdEnv', () => {
  it('reads the PiggerCode session a command runs in', () => {
    expect(readCurrentHappierSessionIdFromEnv({
      [PIGGERCODE_SESSION_ID_ENV_KEY]: 'session-123',
    })).toBe('session-123');
  });

  it.each([undefined, '', '   ', 'offline-123'])(
    'does not expose unusable ambient session id %j',
    (sessionId) => {
      expect(readCurrentHappierSessionIdFromEnv({
        [PIGGERCODE_SESSION_ID_ENV_KEY]: sessionId,
      })).toBeNull();
    },
  );
});
