import type {
    AccountProfile,
    DirectSessionLinkEnsureRequest,
    DirectSessionsSource,
} from '@piggercode/protocol';
import type { AgentId } from './registryCore';
import type { Settings } from '@/sync/domains/settings/settings';
import { CLAUDE_UI_BEHAVIOR } from '@/agents/providers/claude/uiBehavior';
import { CODEX_UI_BEHAVIOR } from '@/agents/providers/codex/uiBehavior';

export type DirectBrowseSourceOption = Readonly<{
    key: string;
    label: string;
    detail?: string;
    source: DirectSessionsSource;
}>;

export type DirectBrowseLinkEnsureRequestExtras = Readonly<
    Partial<Omit<DirectSessionLinkEnsureRequest, 'machineId' | 'providerId' | 'remoteSessionId' | 'titleHint' | 'directoryHint'>>
>;

export type AgentUiBehavior = Readonly<{
    guidance?: Readonly<{
        includeInSessionGettingStartedCliExamples?: boolean;
    }>;
    newSession?: Readonly<{
        /** Optional programs that are installed in the background when the agent is chosen for a new session. */
        getInstallableDepKeys?: (settings: Settings) => readonly string[];
    }>;
    directSessions?: Readonly<{
        browse?: Readonly<{
            order?: number;
            /** Where the agent keeps its conversations; the first one is the user's own home. */
            getSourceOptions?: (ctx: {
                agentId: AgentId;
                profile: Pick<AccountProfile, 'connectedServicesV2'> | null | undefined;
                settings: Settings;
                /** Directory the new session will run in, when the caller has already chosen one. */
                directory?: string | null;
            }) => readonly DirectBrowseSourceOption[];
            buildLinkEnsureRequestExtras?: (ctx: {
                agentId: AgentId;
                source: DirectSessionsSource;
                candidate: Readonly<{ details?: Record<string, unknown> }>;
            }) => DirectBrowseLinkEnsureRequestExtras;
        }>;
    }>;
    payload?: Readonly<{
        buildSpawnSessionExtras?: (settings: Settings) => Record<string, unknown>;
    }>;
}>;

export const AGENTS_UI_BEHAVIOR: Readonly<Record<AgentId, AgentUiBehavior>> = Object.freeze({
    claude: CLAUDE_UI_BEHAVIOR,
    codex: CODEX_UI_BEHAVIOR,
    agy: {},
});

export function getNewSessionInstallableDepKeys(agentId: AgentId, settings: Settings): readonly string[] {
    return AGENTS_UI_BEHAVIOR[agentId].newSession?.getInstallableDepKeys?.(settings) ?? [];
}

export function buildSpawnSessionExtrasFromUiState(agentId: AgentId, settings: Settings): Record<string, unknown> {
    return AGENTS_UI_BEHAVIOR[agentId].payload?.buildSpawnSessionExtras?.(settings) ?? {};
}
