import { describe, expect, it } from 'vitest';
import { buildBackendTargetKey } from '@piggercode/protocol';

import { resolveAccountDefaultPermissionModeFromAccountSettings } from './permissionModeSeed';

function accountDefault(agentId: 'claude' | 'codex', value: string) {
  const targetKey = buildBackendTargetKey({ kind: 'builtInAgent', agentId });
  return resolveAccountDefaultPermissionModeFromAccountSettings({
    agentId,
    accountSettings: { sessionDefaultPermissionModeByTargetKey: { [targetKey]: value } },
  });
}

describe('resolveAccountDefaultPermissionModeFromAccountSettings', () => {
  it('clamps a codex-like plan default to read-only (fail-closed)', () => {
    expect(accountDefault('codex', 'plan')).toBe('read-only');
  });

  it('keeps a plan default for claude', () => {
    expect(accountDefault('claude', 'plan')).toBe('plan');
  });

  it.each([['acceptEdits', 'safe-yolo'], ['bypassPermissions', 'yolo']])('reads the older name %s as %s', (value, mode) => {
    expect(accountDefault('codex', value)).toBe(mode);
  });

  it('has no default where the account set none', () => {
    expect(resolveAccountDefaultPermissionModeFromAccountSettings({ agentId: 'codex', accountSettings: {} })).toBeNull();
  });
});
