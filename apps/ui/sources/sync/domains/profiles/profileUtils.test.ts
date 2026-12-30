import { describe, expect, it } from 'vitest';
import { getBuiltInProfileNameKey } from './profileUtils';

describe('getBuiltInProfileNameKey', () => {
    it('returns the translation key for known built-in profile ids', () => {
        expect(getBuiltInProfileNameKey('anthropic')).toBe('profiles.builtInNames.anthropic');
        expect(getBuiltInProfileNameKey('codex')).toBe('profiles.builtInNames.codex');
    });

    it('returns null for unknown ids', () => {
        expect(getBuiltInProfileNameKey('unknown')).toBeNull();
    });
});
