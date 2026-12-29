import { describe, expect, it } from 'vitest';

import { ClaudeSdkSkillsOptionSchema } from './sdkSkills.js';

describe('Claude SDK skill schemas', () => {
    it('accepts SDK skills option shapes', () => {
        expect(ClaudeSdkSkillsOptionSchema.parse('all')).toBe('all');
        expect(ClaudeSdkSkillsOptionSchema.parse(['reviewer'])).toEqual(['reviewer']);
    });

});
