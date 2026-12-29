import type { CatalogAgentId } from '@/backends/types';
import { readShownConversation } from '@/daemon/sessionEncryption/resolveExistingSessionAttachContext';
import type { TrackedSession } from '@/daemon/types';
import type { Credentials } from '@/persistence';

import { extractResumeIdFromCommand } from './extractResumeIdFromCommand';
import { classifyTrackedSessionRunnerPresence } from './isSessionRunnerActive';
import { resolveTrackedSessionCatalogAgentId } from './resolveTrackedSessionCatalogAgentId';

/** What a running session has to do with a conversation. */
export type ConversationHolder =
  /** It shows the conversation; it has no id yet while its terminal still opens. */
  | Readonly<{ kind: 'session'; sessionId: string | null }>
  /** It started with the conversation, and nobody can tell whether it still shows it. */
  | Readonly<{ kind: 'started-with'; sessionId: string }>
  /** It may have moved to the conversation, and nobody can tell now. */
  | Readonly<{ kind: 'unknown'; sessionId: string }>
  /** It may have moved to the conversation, and nobody will ever tell: the relay has no such session any more. */
  | Readonly<{ kind: 'gone'; sessionId: string }>
  | Readonly<{ kind: 'none' }>;

const STRONGEST_FIRST = ['session', 'started-with', 'unknown', 'gone'] as const satisfies readonly ConversationHolder['kind'][];

type AskedConversation = Readonly<{
  conversationId: string;
  agentId: CatalogAgentId;
  /** The session that is to open the conversation: its own earlier process is not in its way. */
  openingSessionId?: string;
}>;

/** {@link findConversationHolder} among the sessions of this daemon. */
export type FindConversationHolder = (asked: AskedConversation) => Promise<ConversationHolder>;

/**
 * Finds the running session that shows a conversation: two agents working on one conversation lose each other's part of
 * it, and nobody may take its file away under an agent. A session can move to another conversation while it runs
 * (`/clear`, `/resume`), and only its metadata at the relay follow it there. What the daemon remembers is the
 * conversation the session started with: enough to refuse something, never enough to stop the session for it.
 */
export async function findConversationHolder(params: AskedConversation & Readonly<{
  trackedSessions: Iterable<TrackedSession>;
  credentials: Credentials;
}>): Promise<ConversationHolder> {
  const holders = await Promise.all([...params.trackedSessions].map(async (tracked): Promise<ConversationHolder> => {
    const sessionId = tracked.happySessionId?.trim() || null;
    if (sessionId && sessionId === params.openingSessionId) return { kind: 'none' };
    if (resolveTrackedSessionCatalogAgentId(tracked) !== params.agentId) return { kind: 'none' };
    const isRunning = async () => await classifyTrackedSessionRunnerPresence({ tracked }) !== 'absent';

    const shown = sessionId
      ? await readShownConversation({
        sessionId,
        backendTarget: { kind: 'builtInAgent', agentId: params.agentId },
        credentials: params.credentials,
      })
      : { kind: 'unnamed' as const };
    const startedWith = tracked.vendorResumeId ?? tracked.spawnOptions?.resume
      // A terminal registers before it reports its conversation.
      ?? extractResumeIdFromCommand(tracked.processCommand ?? '');
    if (!sessionId || shown.kind === 'named' || shown.kind === 'unnamed') {
      const conversationId = shown.kind === 'named' ? shown.conversationId : startedWith;
      return conversationId === params.conversationId && await isRunning() ? { kind: 'session', sessionId } : { kind: 'none' };
    }
    if (!await isRunning()) return { kind: 'none' };
    if (startedWith === params.conversationId) return { kind: 'started-with', sessionId };
    return { kind: shown.kind === 'gone' ? 'gone' : 'unknown', sessionId };
  }));

  for (const kind of STRONGEST_FIRST) {
    const holder = holders.find((found) => found.kind === kind);
    if (holder) return holder;
  }
  return { kind: 'none' };
}
