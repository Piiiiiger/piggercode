import { expect, it } from 'vitest';

import { sanitizeCliTestEnv } from './cliTestEnv';

it('isolates fixture CLI runs from the parent session input', () => {
  const inheritedEnv = Object.freeze({
    PATH: '/usr/bin',
    PIGGERCODE_DAEMON_PENDING_FIRST_INPUT: JSON.stringify({ text: 'parent session', localId: 'parent-input' }),
  });

  expect(sanitizeCliTestEnv(inheritedEnv)).toEqual({ PATH: '/usr/bin' });
});
