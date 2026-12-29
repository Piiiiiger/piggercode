import { describe, expect, it } from 'vitest';
import {
    isModelMode,
    isPermissionMode,
    normalizePermissionModeForGroup,
    normalizeProfileDefaultPermissionMode,
} from './permissionTypes';

describe('normalizePermissionModeForGroup', () => {
    it('fails closed plan mode to read-only for codexLike', () => {
        expect(normalizePermissionModeForGroup('plan', 'codexLike')).toBe('read-only');
    });

    it('preserves read-only intent for claude', () => {
        expect(normalizePermissionModeForGroup('read-only', 'claude')).toBe('read-only');
    });

    it('preserves codex-like modes for codexLike', () => {
        expect(normalizePermissionModeForGroup('safe-yolo', 'codexLike')).toBe('safe-yolo');
        expect(normalizePermissionModeForGroup('yolo', 'codexLike')).toBe('yolo');
    });

    it('preserves claude modes for claude', () => {
        expect(normalizePermissionModeForGroup('default', 'claude')).toBe('default');
        expect(normalizePermissionModeForGroup('read-only', 'claude')).toBe('read-only');
        expect(normalizePermissionModeForGroup('safe-yolo', 'claude')).toBe('safe-yolo');
        expect(normalizePermissionModeForGroup('yolo', 'claude')).toBe('yolo');
        expect(normalizePermissionModeForGroup('plan', 'claude')).toBe('read-only');
        expect(normalizePermissionModeForGroup('acceptEdits', 'claude')).toBe('safe-yolo');
        expect(normalizePermissionModeForGroup('bypassPermissions', 'claude')).toBe('yolo');
    });
});

describe('isPermissionMode', () => {
    it('returns true for valid permission modes', () => {
        expect(isPermissionMode('default')).toBe(true);
        expect(isPermissionMode('read-only')).toBe(true);
        expect(isPermissionMode('plan')).toBe(true);
    });

    it('returns false for invalid values', () => {
        expect(isPermissionMode('bogus')).toBe(false);
        expect(isPermissionMode(null)).toBe(false);
        expect(isPermissionMode(123)).toBe(false);
    });
});

describe('normalizeProfileDefaultPermissionMode', () => {
    it('preserves codex-like modes for profile defaultPermissionMode', () => {
        expect(normalizeProfileDefaultPermissionMode('read-only')).toBe('read-only');
        expect(normalizeProfileDefaultPermissionMode('safe-yolo')).toBe('safe-yolo');
        expect(normalizeProfileDefaultPermissionMode('yolo')).toBe('yolo');
    });
});

describe('isModelMode', () => {
    it('returns true for non-empty strings', () => {
        expect(isModelMode('default')).toBe(true);
        expect(isModelMode('adaptiveUsage')).toBe(true);
        expect(isModelMode('gpt-5.5')).toBe(true);
        expect(isModelMode('bogus')).toBe(true);
    });

    it('returns false for empty or non-string values', () => {
        expect(isModelMode('')).toBe(false);
        expect(isModelMode(null)).toBe(false);
    });
});
