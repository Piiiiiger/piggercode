import { defineSettingDefinitions } from '@piggercode/protocol';
import { z } from 'zod';

import {
    KeyboardShortcutDisabledCommandIdsSchema,
    KeyboardShortcutOverridesSchema,
} from '../keyboardShortcutSettingSchemas';

export const ACCOUNT_KEYBOARD_SHORTCUT_SETTING_DEFINITIONS = defineSettingDefinitions({
    commandPaletteEnabled: {
        schema: z.boolean(),
        default: false,
        description: 'Enable the command palette shortcut',
        storageScope: 'account',
    },
    keyboardShortcutsV2Enabled: {
        schema: z.boolean(),
        default: false,
        description: 'Enable the unified keyboard shortcut registry',
        storageScope: 'account',
    },
    keyboardSingleKeyShortcutsEnabled: {
        schema: z.boolean(),
        default: false,
        description: 'Enable global single-key keyboard shortcuts where allowed by context',
        storageScope: 'account',
    },
    keyboardShortcutOverridesV1: {
        schema: KeyboardShortcutOverridesSchema,
        default: {},
        description: 'Keyboard shortcut overrides by command id',
        storageScope: 'account',
    },
    keyboardShortcutDisabledCommandIdsV1: {
        schema: KeyboardShortcutDisabledCommandIdsSchema,
        default: [],
        description: 'Disabled keyboard shortcut command ids',
        storageScope: 'account',
    },
});
