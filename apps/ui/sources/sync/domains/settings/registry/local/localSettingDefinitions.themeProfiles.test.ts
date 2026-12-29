import { describe, expect, it } from 'vitest';

import { LOCAL_SETTING_DEFINITIONS } from './localSettingDefinitions';

describe('LOCAL_SETTING_DEFINITIONS theme profiles', () => {
    it('keeps custom theme profiles local-only', () => {
        expect(LOCAL_SETTING_DEFINITIONS.themeProfiles.storageScope).toBe('local');
        expect(LOCAL_SETTING_DEFINITIONS.themeProfiles.default).toEqual({
            profiles: [],
            activeProfileIds: { light: 'terminalLight', dark: 'terminalDark' },
        });
    });
});
