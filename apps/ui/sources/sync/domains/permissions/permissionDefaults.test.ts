import { describe, expect, it } from 'vitest';
import { buildBackendTargetKey } from '@piggercode/protocol';
import type { PermissionMode } from './permissionTypes';
import { readAccountPermissionDefaults, resolveNewSessionDefaultPermissionMode } from './permissionDefaults';

describe('resolveNewSessionDefaultPermissionMode', () => {
    const accountDefaultsByTargetKey = {
        [buildBackendTargetKey({ kind: 'builtInAgent', agentId: 'claude' })]: 'plan' as PermissionMode,
        [buildBackendTargetKey({ kind: 'builtInAgent', agentId: 'codex' })]: 'safe-yolo' as PermissionMode,
    };
    const accountDefaults = readAccountPermissionDefaults(accountDefaultsByTargetKey, ['claude', 'codex']);

    it('reads account defaults from backend target keys', () => {
        expect(readAccountPermissionDefaults(accountDefaultsByTargetKey, ['claude', 'codex'])).toEqual({
            byTargetKey: {
                [buildBackendTargetKey({ kind: 'builtInAgent', agentId: 'claude' })]: 'plan',
                [buildBackendTargetKey({ kind: 'builtInAgent', agentId: 'codex' })]: 'safe-yolo',
            },
        });
    });

    it('uses the account default of the agent', () => {
        // "plan" is a session mode now; as a permission mode it counts as read-only.
        expect(resolveNewSessionDefaultPermissionMode({ agentType: 'claude', accountDefaults })).toBe('read-only');
        expect(resolveNewSessionDefaultPermissionMode({ agentType: 'codex', accountDefaults })).toBe('safe-yolo');
    });
});
