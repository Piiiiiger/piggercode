import { afterEach, describe, expect, it, vi } from 'vitest';

import { skipWithout } from './machineNeeds';

afterEach(() => vi.unstubAllEnvs());

describe('skipWithout', () => {
  it('leaves the tests out where something is missing, and runs them where everything is there', () => {
    vi.stubEnv('CI', '');
    expect(skipWithout({ tmux: false, socat: true })).toBe(true);
    expect(skipWithout({ tmux: true, socat: true })).toBe(false);
  });

  it('fails in CI and names what is missing', () => {
    vi.stubEnv('CI', 'true');
    expect(() => skipWithout({ tmux: false, socat: true })).toThrow(/tmux/);
    expect(skipWithout({ tmux: true })).toBe(false);
  });
});
