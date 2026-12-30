import {
    ConnectedServicesDefaultAuthByAgentIdV1Schema,
    ConnectedServicesAdditionalDefaultAuthByAgentIdV2Schema,
    DEFAULT_CONNECTED_SERVICES_ADDITIONAL_DEFAULT_AUTH_BY_AGENT_ID_V2,
    ConnectedServicesManagementV1Schema,
    ConnectedServicesProfilePriorityByKeySchema,
    ConnectedServicesProviderStateSharingSettingsV1Schema,
    DEFAULT_CONNECTED_SERVICES_DEFAULT_AUTH_BY_AGENT_ID_V1,
    DEFAULT_CONNECTED_SERVICES_MANAGEMENT_V1,
    DEFAULT_CONNECTED_SERVICES_PROVIDER_STATE_SHARING_SETTINGS_V1,
    defineSettingDefinitions,
} from '@piggercode/protocol';
import { z } from 'zod';

export const ACCOUNT_CONNECTED_SERVICES_SETTING_DEFINITIONS = defineSettingDefinitions({
    connectedServicesDefaultProfileByServiceId: {
        schema: z.record(z.string(), z.string()).default({}),
        default: {},
        description: 'Default connected service profileId per serviceId (used for new-session bindings)',
        storageScope: 'account',
    },
    connectedServicesProfileLabelByKey: {
        schema: z.record(z.string(), z.string()).default({}),
        default: {},
        description: 'User-defined label per connected service profile, keyed by "serviceId/profileId"',
        storageScope: 'account',
    },
    connectedServicesProfilePriorityByKey: {
        schema: ConnectedServicesProfilePriorityByKeySchema.default({}),
        default: {},
        description: 'User-defined integer priority per connected service profile, keyed by "serviceId/profileId"',
        storageScope: 'account',
    },
    connectedServicesQuotaPinnedMeterIdsByKey: {
        schema: z.record(z.string(), z.array(z.string())).default({}),
        default: {},
        description: 'Pinned connected service quota meter ids per profile, keyed by "serviceId/profileId". Pinned meters lead account summaries; composer gauges combine global windows with reliable favorites.',
        storageScope: 'account',
    },
    connectedServicesCollapsedItemKeysV1: {
        schema: z.record(z.string(), z.boolean()).default({}),
        default: {},
        description:
            'Connected-service account/pool-member collapse state, keyed by serviceId:account:profileId / serviceId:pool:groupId:profileId. Sparse: only stores deviations from the per-variant default.',
        storageScope: 'account',
    },
    connectedServicesQuotaSummaryStrategyByKey: {
        schema: z.record(z.string(), z.enum(['primary', 'min_remaining'])).default({}),
        default: {},
        description: 'Connected service quota summary strategy per profile, keyed by "serviceId/profileId"',
        storageScope: 'account',
    },
    connectedServicesDefaultAuthByAgentIdV1: {
        schema: ConnectedServicesDefaultAuthByAgentIdV1Schema,
        default: DEFAULT_CONNECTED_SERVICES_DEFAULT_AUTH_BY_AGENT_ID_V1,
        description: 'Default connected-service auth bindings per agent',
        storageScope: 'account',
    },
    connectedServicesAdditionalDefaultAuthByAgentIdV2: {
        schema: ConnectedServicesAdditionalDefaultAuthByAgentIdV2Schema,
        default: DEFAULT_CONNECTED_SERVICES_ADDITIONAL_DEFAULT_AUTH_BY_AGENT_ID_V2,
        description: 'Default auth bindings for services newer than the released V1 reader',
        storageScope: 'account',
    },
    connectedServicesDefaultAuthPoolAdoptionDismissedByKey: {
        schema: z.record(z.string(), z.boolean()).default({}),
        default: {},
        description:
            'Dismissed one-time "adopt this autoSwitch pool" default-auth suggestions, keyed by "agentId:serviceId:groupId". Suppresses the nudge so it does not re-appear once the user keeps the literal profile default.',
        storageScope: 'account',
    },
    connectedServicesManagementV1: {
        // Malformed management settings manage nothing (fail closed), matching the protocol account settings.
        schema: ConnectedServicesManagementV1Schema
            .catch(DEFAULT_CONNECTED_SERVICES_MANAGEMENT_V1)
            .default(DEFAULT_CONNECTED_SERVICES_MANAGEMENT_V1),
        default: DEFAULT_CONNECTED_SERVICES_MANAGEMENT_V1,
        description: 'Which machine manages subscription logins for the account, and whether account pools are paused',
        storageScope: 'account',
    },
    connectedServicesProviderStateSharingSettingsV1: {
        schema: ConnectedServicesProviderStateSharingSettingsV1Schema,
        default: DEFAULT_CONNECTED_SERVICES_PROVIDER_STATE_SHARING_SETTINGS_V1,
        description: 'Connected-service provider configuration and state sharing policy',
        storageScope: 'account',
    },
});
