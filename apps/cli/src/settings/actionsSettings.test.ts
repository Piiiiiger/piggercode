import { describe, expect, it } from 'vitest';

import { readActionsSettingsFromEnv } from './actionsSettings';

describe('actionsSettings (env)', () => {
  it('parses PIGGERCODE_ACTIONS_SETTINGS_V1 as a validated settings object and filters unknown action ids', () => {
    const prev = process.env.PIGGERCODE_ACTIONS_SETTINGS_V1;
    process.env.PIGGERCODE_ACTIONS_SETTINGS_V1 = JSON.stringify({
      v: 1,
      actions: {
        'review.start': { enabled: false, disabledSurfaces: [], disabledPlacements: [] },
        'unknown.action': { enabled: false, disabledSurfaces: [], disabledPlacements: [] },
      },
    });
    try {
      expect(Object.keys(readActionsSettingsFromEnv().actions)).toEqual(['review.start']);
    } finally {
      if (prev === undefined) delete process.env.PIGGERCODE_ACTIONS_SETTINGS_V1;
      else process.env.PIGGERCODE_ACTIONS_SETTINGS_V1 = prev;
    }
  });
});
