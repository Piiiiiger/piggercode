import {
    NotificationChannelsV1Schema,
    deriveExpoPushNotificationChannelFromLegacySettings,
    DEFAULT_NOTIFICATIONS_SETTINGS_V1,
    NotificationsSettingsV1Schema,
    defineSettingDefinitions,
} from '@piggercode/protocol';
import { z } from 'zod';

export const ACCOUNT_WORKFLOW_SETTING_DEFINITIONS = defineSettingDefinitions({
    preferredLanguage: {
        schema: z.string().nullable(),
        default: null,
        description: 'Preferred UI language (null for auto-detect from device locale)',
        storageScope: 'account',
    },
    // Written by the phone itself, never chosen: no settings row.
    pushDeviceLanguage: {
        schema: z.string().nullable(),
        default: null,
        description: 'Language of the phone that last registered for push notifications; pushes use it while preferredLanguage is null',
        storageScope: 'account',
    },
    notificationsSettingsV1: {
        schema: NotificationsSettingsV1Schema,
        default: DEFAULT_NOTIFICATIONS_SETTINGS_V1,
        description: 'Push notification preferences (account-level)',
        storageScope: 'account',
    },
    notificationChannelsV1: {
        schema: NotificationChannelsV1Schema,
        default: [deriveExpoPushNotificationChannelFromLegacySettings(DEFAULT_NOTIFICATIONS_SETTINGS_V1)],
        description: 'Canonical outbound notification channels (account-level)',
        storageScope: 'account',
    },
});
