import type { AgentUiBehavior } from '@/agents/registry/registryUiBehavior';
import { resolveClaudeBrowseSourceOptions } from '@/agents/providers/claude/directSessions/resolveClaudeBrowseSourceOptions';

export const CLAUDE_UI_BEHAVIOR: AgentUiBehavior = {
    mcpServers: {
        supportsDetectedConfigScan: true,
    },
    directSessions: {
        browse: {
            order: 20,
            getSourceOptions: () => resolveClaudeBrowseSourceOptions(),
        },
    },
};
