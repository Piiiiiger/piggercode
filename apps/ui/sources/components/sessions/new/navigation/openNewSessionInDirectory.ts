import type { AgentId } from '@piggercode/agents';
import type { Router } from 'expo-router';

import { buildNewSessionTempDataFromSessionConfiguration } from '@/components/sessions/authoring/draft/sessionConfigurationSeed';
import { storeTempData, type NewSessionData } from '@/utils/sessions/tempDataStore';

import { resolveNewSessionDraftRouteIdentity } from './newSessionDraftRouteIdentity';
import { buildNewSessionLaunchRouteParams } from './newSessionRouteParams';

/** Opens the new-session page, with a draft of its own, for a folder on one of the user's computers. */
export function openNewSessionInDirectory(router: Pick<Router, 'push'>, params: Readonly<{
    serverId: string | null;
    machineId: string;
    directory: string;
    /** The agent to start when no seed session names one. */
    agentId?: AgentId | null;
    /** When set, the new session starts with this session's agent, model and other choices. */
    seedSession?: Parameters<typeof buildNewSessionTempDataFromSessionConfiguration>[0]['session'] | null;
    /** What the page has written in its text box, for the user to read and send. */
    prompt?: string;
}>): void {
    const { machineId, directory, seedSession, prompt } = params;
    const seed: NewSessionData | null = seedSession
        ? buildNewSessionTempDataFromSessionConfiguration({ session: seedSession, machineId, directoryOverride: directory })
        : null;
    const prepared: NewSessionData | null = prompt
        ? { ...(seed ?? { machineId, directory, replacePersistedDraftSelections: true }), prompt }
        : seed;
    router.push({
        pathname: '/new',
        params: {
            ...buildNewSessionLaunchRouteParams({
                draftId: resolveNewSessionDraftRouteIdentity({ routeDraftId: undefined }).draftId,
                machineId,
                directory,
                targetServerId: params.serverId,
            }),
            ...(params.agentId ? { agentType: params.agentId } : {}),
            ...(prepared ? { dataId: storeTempData(prepared) } : {}),
        },
    });
}
