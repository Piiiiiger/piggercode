import { INSTALLABLE_KEYS } from '@piggercode/protocol/installables';
import { resolveCodexSpawnExtrasFromSettings } from '@piggercode/agents';
import { resolveCodexBrowseSourceOptions } from '@/agents/providers/codex/directSessions/resolveCodexBrowseSourceOptions';
import { resolveCodexLinkEnsureRequestExtras } from '@/agents/providers/codex/directSessions/resolveCodexLinkEnsureRequestExtras';
import { resolveCodexLockedBrowseSourceOption } from '@/agents/providers/codex/directSessions/resolveCodexLockedBrowseSourceOption';

import type { AgentUiBehavior } from '@/agents/registry/registryUiBehavior';

export const CODEX_UI_BEHAVIOR: AgentUiBehavior = {
    guidance: {
        includeInSessionGettingStartedCliExamples: true,
    },
    mcpServers: {
        supportsDetectedConfigScan: true,
    },
    newSession: {
        getInstallableDepKeys: (settings) => (
            resolveCodexSpawnExtrasFromSettings(settings).codexBackendMode === 'acp' ? [INSTALLABLE_KEYS.CODEX_ACP] : []
        ),
    },
    directSessions: {
        browse: {
            order: 10,
            getSourceOptions: ({ profile, settings }) => resolveCodexBrowseSourceOptions({ profile, settings }),
            resolveLockedSourceOption: ({ sourceOptions, agentOptionState }) => (
                resolveCodexLockedBrowseSourceOption({ sourceOptions, agentOptionState })
            ),
            buildLinkEnsureRequestExtras: ({ candidate, source }) => (
                source.kind === 'codexHome'
                    ? resolveCodexLinkEnsureRequestExtras({ candidate, source })
                    : {}
            ),
        },
    },
    payload: {
        buildSpawnSessionExtras: (settings) => {
            const { codexBackendMode } = resolveCodexSpawnExtrasFromSettings(settings);
            return codexBackendMode ? { codexBackendMode } : {};
        },
    },
};
