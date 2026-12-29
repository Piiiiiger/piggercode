import type { FeatureId } from '@piggercode/protocol';
import type { TranslationKey } from '@/text';

export type UiFeatureDefinition = Readonly<{
    settingsToggle?: Readonly<{
        showInSettings: boolean;
        isExperimental: boolean;
        defaultEnabled: boolean;
        titleKey: TranslationKey;
        subtitleKey: TranslationKey;
        icon: Readonly<{
            ioniconName: string;
            color: string;
        }>;
    }>;
}>;

export const UI_FEATURE_REGISTRY = {
    automations: {
        settingsToggle: undefined,
    },
    'execution.runs': {
        settingsToggle: undefined,
    },
    'pets.companion': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.expPetsCompanion',
            subtitleKey: 'settingsFeatures.expPetsCompanionSubtitle',
            icon: { ioniconName: 'paw-outline', color: '#34C759' },
        },
    },
    'pets.sync': {
        settingsToggle: undefined,
    },
    'encryption.plaintextStorage': {
        settingsToggle: undefined,
    },
    'encryption.plaintextMachine': {
        settingsToggle: undefined,
    },
    'encryption.accountOptOut': {
        settingsToggle: undefined,
    },
    voice: {
        settingsToggle: undefined,
    },
    'voice.happierVoice': {
        settingsToggle: undefined,
    },
    'voice.agent': {
        settingsToggle: undefined,
    },
    connectedServices: {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.expConnectedServices',
            subtitleKey: 'settingsFeatures.expConnectedServicesSubtitle',
            icon: { ioniconName: 'link-outline', color: '#007AFF' },
        },
    },
    'connectedServices.quotas': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.expConnectedServicesQuotas',
            subtitleKey: 'settingsFeatures.expConnectedServicesQuotasSubtitle',
            icon: { ioniconName: 'analytics-outline', color: '#34C759' },
        },
    },
    'connectedServices.accountGroups': {
        settingsToggle: undefined,
    },
    'connectedServices.subscription': { settingsToggle: undefined },
    'connectedServices.quotaRecoveryCreditDetails': { settingsToggle: undefined },
    'connectedServices.autoQuotaReset': { settingsToggle: undefined },
    'connectedServices.autoDisablePlanInvalid': { settingsToggle: undefined },
    'connectedServices.poolQuotaLimitSelection': { settingsToggle: undefined },
    'connectedServices.poolExpiryFirst': { settingsToggle: undefined },
    'connectedServices.accountFallback': {
        settingsToggle: undefined,
    },
    channelBridges: {
        settingsToggle: undefined,
    },
    'channelBridges.telegram': {
        settingsToggle: undefined,
    },
    'updates.ota': {
        settingsToggle: undefined,
    },
    'sharing.session': {
        settingsToggle: undefined,
    },
    'sharing.public': {
        settingsToggle: undefined,
    },
    'sharing.contentKeys': {
        settingsToggle: undefined,
    },
    'sharing.pendingQueueV2': {
        settingsToggle: undefined,
    },
    'sharing.pendingDeliveryState': {
        settingsToggle: undefined,
    },
    sessions: {
        settingsToggle: undefined,
    },
    // Server-gated like `sessions.handoff` and `sessions.usageLimitRecovery`:
    // availability is decided by the server enabled bit, not a user toggle.
    'sessions.agentSwitching': {
        settingsToggle: undefined,
    },
    'sessions.drafts': {
        settingsToggle: undefined,
    },
    'sessions.folders': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.expSessionsFolders',
            subtitleKey: 'settingsFeatures.expSessionsFoldersSubtitle',
            icon: { ioniconName: 'folder-outline', color: '#5856D6' },
        },
    },
    'sessions.handoff': {
        settingsToggle: undefined,
    },
    'sessions.usageLimitRecovery': {
        settingsToggle: undefined,
    },
    machines: {
        settingsToggle: undefined,
    },
    'machines.transfer': {
        settingsToggle: undefined,
    },
    'machines.transfer.directPeer': {
        settingsToggle: undefined,
    },
    'machines.transfer.serverRouted': {
        settingsToggle: undefined,
    },
    'social.friends': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: true,
            // Historically not auto-enabled by the experiments master switch; keep it opt-in.
            defaultEnabled: false,
            titleKey: 'settingsFeatures.expFriends',
            subtitleKey: 'settingsFeatures.expFriendsSubtitle',
            icon: { ioniconName: 'people-outline', color: '#007AFF' },
        },
    },
    'inbox.global': {
        settingsToggle: undefined,
    },
    'actions.approvals': {
        settingsToggle: undefined,
    },
    'prompts.library': {
        settingsToggle: undefined,
    },
    'prompts.assets.external': {
        settingsToggle: undefined,
    },
    'prompts.skills.registries': {
        settingsToggle: undefined,
    },
    'sessions.direct': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.expSessionsDirect',
            subtitleKey: 'settingsFeatures.expSessionsDirectSubtitle',
            icon: { ioniconName: 'albums-outline', color: '#34C759' },
        },
    },
    'agent.goals': {
        settingsToggle: undefined,
    },
    'providers.codex.appServer.goals': {
        settingsToggle: undefined,
    },
    'providers.codex.appServer.plugins': {
        settingsToggle: undefined,
    },
    'providers.codex.appServer.structuredInput': {
        settingsToggle: undefined,
    },
    'providers.codex.appServer.permissionProfiles': {
        settingsToggle: undefined,
    },
    'providers.claude.unifiedTerminal': {
        settingsToggle: undefined,
    },
    'providers.claude.unifiedTerminal.tuiRuntimeControl': {
        settingsToggle: undefined,
    },
    'auth.recovery.providerReset': {
        settingsToggle: undefined,
    },
    'auth.pairing.desktopQrMobileScan': {
        settingsToggle: undefined,
    },
    'auth.login.keyChallenge': {
        settingsToggle: undefined,
    },
    'auth.mtls': {
        settingsToggle: undefined,
    },
    'e2ee.keylessAccounts': {
        settingsToggle: undefined,
    },
    'app.ui.sessionGettingStartedGuidance': {
        settingsToggle: undefined,
    },
    bugReports: {
        settingsToggle: undefined,
    },
    'attachments.uploads': {
        settingsToggle: undefined,
    },
    'session.media.generated': {
        settingsToggle: undefined,
    },
    'scm.writeOperations': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: true,
            defaultEnabled: false,
            titleKey: 'settingsFeatures.expScmOperations',
            subtitleKey: 'settingsFeatures.expScmOperationsSubtitle',
            icon: { ioniconName: 'git-branch-outline', color: '#FF9500' },
        },
    },
    'files.reviewComments': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.expFilesReviewComments',
            subtitleKey: 'settingsFeatures.expFilesReviewCommentsSubtitle',
            icon: { ioniconName: 'chatbox-ellipses-outline', color: '#34C759' },
        },
    },
    'files.diffSyntaxHighlighting': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.expFilesDiffSyntaxHighlighting',
            subtitleKey: 'settingsFeatures.expFilesDiffSyntaxHighlightingSubtitle',
            icon: { ioniconName: 'color-palette-outline', color: '#007AFF' },
        },
    },
    'files.syntaxHighlighting.advanced': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.expFilesAdvancedSyntaxHighlighting',
            subtitleKey: 'settingsFeatures.expFilesAdvancedSyntaxHighlightingSubtitle',
            icon: { ioniconName: 'sparkles-outline', color: '#AF52DE' },
        },
    },
    'memory.search': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: true,
            defaultEnabled: false,
            titleKey: 'settingsFeatures.expMemorySearch',
            subtitleKey: 'settingsFeatures.expMemorySearchSubtitle',
            icon: { ioniconName: 'search-outline', color: '#34C759' },
        },
    },
    'terminal.embeddedPty': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.expEmbeddedTerminal',
            subtitleKey: 'settingsFeatures.expEmbeddedTerminalSubtitle',
            icon: { ioniconName: 'terminal-outline', color: '#AF52DE' },
        },
    },
    'mcp.servers': {
        settingsToggle: undefined,
    },
    'files.editor': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: false,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.expFilesEditor',
            subtitleKey: 'settingsFeatures.expFilesEditorSubtitle',
            icon: { ioniconName: 'create-outline', color: '#FF9500' },
        },
    },
    'files.markdownRichEditor': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: true,
            defaultEnabled: false,
            titleKey: 'settingsFeatures.expMarkdownRichEditor',
            subtitleKey: 'settingsFeatures.expMarkdownRichEditorSubtitle',
            icon: { ioniconName: 'document-text-outline', color: '#AF52DE' },
        },
    },
    'zen.navigation': {
        settingsToggle: undefined,
    },
    'usage.reporting': {
        settingsToggle: {
            showInSettings: true,
            isExperimental: true,
            defaultEnabled: true,
            titleKey: 'settingsFeatures.expUsageReporting',
            subtitleKey: 'settingsFeatures.expUsageReportingSubtitle',
            icon: { ioniconName: 'analytics-outline', color: '#007AFF' },
        },
    },
} satisfies Readonly<Record<FeatureId, UiFeatureDefinition>>;

export function getUiFeatureDefinition(featureId: FeatureId): UiFeatureDefinition {
    return UI_FEATURE_REGISTRY[featureId];
}
