import { describe, expect, it } from 'vitest';

import { isSafePermissionModeForIntent } from './executionRunPolicy';

describe('isSafePermissionModeForIntent', () => {
  it('lets only a delegated run write', () => {
    expect(isSafePermissionModeForIntent('review', 'no_tools')).toBe(true);
    expect(isSafePermissionModeForIntent('plan', 'read_only')).toBe(true);
    expect(isSafePermissionModeForIntent('review', 'workspace_write')).toBe(false);
    expect(isSafePermissionModeForIntent('plan', 'workspace_write')).toBe(false);
    expect(isSafePermissionModeForIntent('delegate', 'workspace_write')).toBe(true);
  });

  it('accepts canonical UI read-only aliases for safe review-like intents', () => {
    expect(isSafePermissionModeForIntent('review', 'read-only')).toBe(true);
    expect(isSafePermissionModeForIntent('plan', 'read only')).toBe(true);
    expect(isSafePermissionModeForIntent('plan', 'readonly')).toBe(true);
    expect(isSafePermissionModeForIntent('review', 'safe-yolo')).toBe(false);
  });
});
