import { describe, expect, it } from 'vitest';

import { evaluateFeatureBuildPolicy, parseFeatureBuildPolicy } from './buildPolicy.js';

describe('feature build policy', () => {
  it('parses allow and deny lists', () => {
    const parsed = parseFeatureBuildPolicy({
      allowRaw: 'automations,social.friends,unknown-id',
      denyRaw: 'social.friends,bugReports',
    });

    expect(parsed.allow).toEqual(['automations', 'social.friends']);
    expect(parsed.deny).toEqual(['social.friends', 'bugReports']);
  });

  it('applies deny over allow', () => {
    const parsed = parseFeatureBuildPolicy({
      allowRaw: 'automations,social.friends',
      denyRaw: 'social.friends',
    });

    expect(evaluateFeatureBuildPolicy(parsed, 'automations')).toBe('allow');
    expect(evaluateFeatureBuildPolicy(parsed, 'social.friends')).toBe('deny');
    expect(evaluateFeatureBuildPolicy(parsed, 'bugReports')).toBe('deny');
  });

  it('treats missing allow entries as neutral when allowlist is empty', () => {
    const parsed = parseFeatureBuildPolicy({
      allowRaw: '',
      denyRaw: 'social.friends',
    });

    expect(evaluateFeatureBuildPolicy(parsed, 'automations')).toBe('neutral');
    expect(evaluateFeatureBuildPolicy(parsed, 'social.friends')).toBe('deny');
  });
});
