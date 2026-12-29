import { describe, expect, it } from 'vitest';
import { getBuiltInProfileNameKey } from './profileUtils';

describe('getBuiltInProfileNameKey', () => {
    it('returns the translation key for known built-in profile ids', () => {
        expect(getBuiltInProfileNameKey('anthropic')).toBe('profiles.builtInNames.anthropic');
        expect(getBuiltInProfileNameKey('deepseek')).toBe('profiles.builtInNames.deepseek');
        expect(getBuiltInProfileNameKey('zai')).toBe('profiles.builtInNames.zai');
        expect(getBuiltInProfileNameKey('openai')).toBe('profiles.builtInNames.openai');
        expect(getBuiltInProfileNameKey('azure-openai')).toBe('profiles.builtInNames.azureOpenai');
    });

    it('returns null for unknown ids', () => {
        expect(getBuiltInProfileNameKey('unknown')).toBeNull();
    });
});
