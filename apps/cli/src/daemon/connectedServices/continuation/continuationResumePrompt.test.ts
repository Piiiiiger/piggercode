import { accountSettingsParse } from '@piggercode/protocol';
import { describe, expect, it } from 'vitest';

import { usageLimitContinuation } from './continuationResumePrompt';

describe('usageLimitContinuation', () => {
  it('is the sentence the account chose, or none when the user goes on by hand', () => {
    const chosen = (usageLimitRecoverySettingsV1: unknown) => usageLimitContinuation(accountSettingsParse({ usageLimitRecoverySettingsV1 }));
    const standard = usageLimitContinuation(accountSettingsParse({}));
    expect(standard.continuationPrompt).toMatch(/continue/i);
    // Before any settings were read.
    expect(usageLimitContinuation(null)).toEqual(standard);

    expect(chosen({ v: 1, resumePromptMode: 'custom', customResumePrompt: ' Go on with the tests. ' }))
      .toEqual({ continuationPrompt: 'Go on with the tests.' });
    // Chosen, but nothing written.
    expect(chosen({ v: 1, resumePromptMode: 'custom' })).toEqual(standard);
    expect(chosen({ v: 1, resumePromptMode: 'off', customResumePrompt: 'Go on with the tests.' })).toEqual({});
  });
});
