import { parseBooleanEnv, type FeatureId } from '@piggercode/protocol';
import type { Settings } from '@/sync/domains/settings/settings';
import { resolveUiFeatureToggleEnabled } from './featureRegistry';

export type FeatureLocalPolicySettings = Pick<Settings, 'experiments' | 'featureToggles'>;

type FeatureLocalPolicyResolver = (settings: FeatureLocalPolicySettings) => boolean;

const LOCAL_POLICY_BY_FEATURE: Readonly<Partial<Record<FeatureId, FeatureLocalPolicyResolver>>> = {
    'pets.companion': (settings) => resolveUiFeatureToggleEnabled(settings, 'pets.companion'),
    connectedServices: (settings) =>
        parseBooleanEnv(process.env.EXPO_PUBLIC_PIGGERCODE_FEATURE_CONNECTED_SERVICES__ENABLED, true)
        && resolveUiFeatureToggleEnabled(settings, 'connectedServices'),
    'connectedServices.quotas': (settings) => resolveUiFeatureToggleEnabled(settings, 'connectedServices.quotas'),
    'updates.ota': () => parseBooleanEnv(process.env.EXPO_PUBLIC_PIGGERCODE_FEATURE_UPDATES_OTA__ENABLED, true),
    'social.friends': (settings) => resolveUiFeatureToggleEnabled(settings, 'social.friends'),
    'auth.recovery.providerReset': () => true,
    'app.ui.sessionGettingStartedGuidance': () => true,
    bugReports: () => true,
    'scm.writeOperations': (settings) => resolveUiFeatureToggleEnabled(settings, 'scm.writeOperations'),
    'files.reviewComments': (settings) => resolveUiFeatureToggleEnabled(settings, 'files.reviewComments'),
    'files.diffSyntaxHighlighting': (settings) => resolveUiFeatureToggleEnabled(settings, 'files.diffSyntaxHighlighting'),
    'files.editor': (settings) => resolveUiFeatureToggleEnabled(settings, 'files.editor'),
    'files.markdownRichEditor': (settings) => resolveUiFeatureToggleEnabled(settings, 'files.markdownRichEditor'),
    'files.syntaxHighlighting.advanced': (settings) => resolveUiFeatureToggleEnabled(settings, 'files.syntaxHighlighting.advanced'),
    'memory.search': (settings) => resolveUiFeatureToggleEnabled(settings, 'memory.search'),
    'terminal.embeddedPty': (settings) => resolveUiFeatureToggleEnabled(settings, 'terminal.embeddedPty'),
    'sessions.folders': (settings) => resolveUiFeatureToggleEnabled(settings, 'sessions.folders'),
    'sessions.direct': (settings) => resolveUiFeatureToggleEnabled(settings, 'sessions.direct'),
    'usage.reporting': (settings) => resolveUiFeatureToggleEnabled(settings, 'usage.reporting'),
};

export function resolveLocalFeaturePolicyEnabled(featureId: FeatureId, settings: FeatureLocalPolicySettings): boolean {
    const resolver = LOCAL_POLICY_BY_FEATURE[featureId];
    if (!resolver) return true;
    return resolver(settings);
}
