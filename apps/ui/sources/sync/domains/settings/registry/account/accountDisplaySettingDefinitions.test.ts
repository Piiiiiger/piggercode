import { describe, expect, it } from 'vitest';

import { ACCOUNT_DISPLAY_SETTING_DEFINITIONS } from './accountDisplaySettingDefinitions';
import { applySettings, settingsParse } from '../../settings';

describe('ACCOUNT_DISPLAY_SETTING_DEFINITIONS', () => {
    it('reads missing chat wrapping preferences with backwards-compatible defaults and preserves explicit choices', () => {
        const oldSettings = settingsParse({ wrapLinesInDiffs: true });
        expect(oldSettings.showChatCodeBlockWrapControls).toBe(true);
        expect(oldSettings.wrapChatCodeBlocks).toBe(false);
        const configured = applySettings(oldSettings, { showChatCodeBlockWrapControls: false, wrapChatCodeBlocks: true });
        const reread = settingsParse(configured);
        expect(reread.showChatCodeBlockWrapControls).toBe(false);
        expect(reread.wrapChatCodeBlocks).toBe(true);
        expect(reread.wrapLinesInDiffs).toBe(true);
    });

    it('enables cockpit lateral session swiping by default as a synced account setting', () => {
        const definition = ACCOUNT_DISPLAY_SETTING_DEFINITIONS.sessionCockpitSwipeNavigationEnabled;

        expect(definition.default).toBe(true);
        expect(definition.storageScope).toBe('account');
        expect(definition.schema.safeParse(false).success).toBe(true);
        expect(definition.schema.safeParse('off').success).toBe(false);
    });
});
