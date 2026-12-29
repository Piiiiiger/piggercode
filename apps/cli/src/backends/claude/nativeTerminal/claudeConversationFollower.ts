import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { applyProviderSessionInfoUpdate } from '@/agent/acp/runtime/providerSessionInfoState';
import type { Metadata } from '@/api/types';
import { getProjectPath } from '@/backends/claude/utils/path';
import { startFileWatcher } from '@/integrations/watcher/startFileWatcher';
import type { NativeTerminalSessionClient } from '@/terminal/nativeTerminal/runNativeTerminalSession';
import { logger } from '@/ui/logger';

import type { ClaudeShownConversation } from './claudeSessionStatusFollower';
import { createClaudeTranscriptTitleFollower } from './claudeTranscriptTitleFollower';

/** A conversation and the file Claude keeps it in, or will keep it in from its first message on. */
export type ClaudeConversationFile = Readonly<{ claudeSessionId: string; transcriptPath: string }>;

/** The title stays until the next conversation has one; an older session never said whose it is. */
function sayWhoseTitle(metadata: Metadata): Metadata {
  if (!metadata.claudeSessionId || metadata.providerSessionInfoV1) return metadata;
  return applyProviderSessionInfoUpdate({
    metadata, provider: 'claude', sessionId: metadata.claudeSessionId, observedAt: Date.now(), update: {},
  });
}

/**
 * Keeps the session on the conversation its Claude shows, which `/clear` and `/resume` change: records its id, so the
 * session opens it again, and names the session after the title Claude gives it (a `/rename` wins). `show` gets what
 * Claude's record says each time it is read; a write the relay rejected is tried again then. Writes run one at a time,
 * and what Claude no longer shows is not written.
 */
export function followClaudeConversation(params: Readonly<{
  session: NativeTerminalSessionClient;
  claudeConfigDir: string;
  /** The folder Claude was started in. */
  directory: string;
  /** The conversation Claude was started with. */
  started: ClaudeConversationFile;
  /** Called when Claude shows another conversation, or keeps the one shown in another file. */
  onShown: (file: ClaudeConversationFile) => void;
}>): Readonly<{
  show: (conversation: ClaudeShownConversation) => void;
  stop: () => Promise<void>;
}> {
  const projectDir = getProjectPath(params.directory, params.claudeConfigDir);
  // Looked up once for each folder: that reads the folder itself, which another computer may share here.
  let worksIn = { directory: params.directory, projectDir };
  let file = params.started;
  let title: string | null = null;
  let recorded: Readonly<{ claudeSessionId: string | null; title: string | null }> = {
    claudeSessionId: params.session.getMetadataSnapshot?.()?.claudeSessionId ?? null,
    title: null,
  };
  let writing: Promise<void> | null = null;

  const isRecorded = (): boolean => (
    file.claudeSessionId === recorded.claudeSessionId && (title === null || title === recorded.title)
  );
  const write = async (claudeSessionId: string, shownTitle: string | null): Promise<void> => {
    if (claudeSessionId !== recorded.claudeSessionId) {
      await params.session.updateMetadata((metadata) => ({ ...sayWhoseTitle(metadata), claudeSessionId }));
      recorded = { claudeSessionId, title: null };
    }
    if (shownTitle !== null && shownTitle !== recorded.title) {
      await params.session.updateMetadata((metadata) => applyProviderSessionInfoUpdate({
        metadata,
        provider: 'claude',
        sessionId: claudeSessionId,
        observedAt: Date.now(),
        update: { title: shownTitle },
        titlePolicy: 'follow',
      }));
      recorded = { claudeSessionId, title: shownTitle };
    }
  };
  const record = (): void => {
    if (writing || isRecorded()) return;
    const { claudeSessionId } = file;
    const shownTitle = title;
    writing = write(claudeSessionId, shownTitle)
      .catch((error) => {
        logger.debug('[claude-terminal] Could not record the conversation Claude shows', error);
      })
      .finally(() => {
        writing = null;
        // Claude went on meanwhile. The same again waits for the next look: a relay that is away gets a pause.
        if (file.claudeSessionId !== claudeSessionId || title !== shownTitle) record();
      });
  };

  /** Reads the title in `followed` each time Claude writes there, as long as it is the file of what Claude shows. */
  const followTitle = (followed: ClaudeConversationFile): (() => Promise<void>) => {
    const follower = createClaudeTranscriptTitleFollower(followed.transcriptPath);
    let reading: Promise<void> | null = null;
    let readAgain = false;
    const read = async (): Promise<void> => {
      do {
        readAgain = false;
        try {
          const changed = await follower.readChanges();
          if (file !== followed) return;
          title = changed ?? title;
          record();
        } catch (error) {
          // A change that came in meanwhile is still read.
          logger.debug('[claude-terminal] Could not read the title of the conversation', error);
        }
      } while (readAgain);
    };
    const stopWatching = startFileWatcher(followed.transcriptPath, () => {
      readAgain = true;
      reading ??= read().finally(() => {
        reading = null;
      });
    });
    return async () => {
      await stopWatching();
      await reading;
    };
  };
  let stopTitle = followTitle(file);

  /** Claude writes on in the file it found; it moves the file when it goes to work in a worktree. */
  const transcriptOf = ({ claudeSessionId, cwd }: ClaudeShownConversation): string => {
    if (claudeSessionId === file.claudeSessionId && existsSync(file.transcriptPath)) return file.transcriptPath;
    if (cwd !== worksIn.directory) worksIn = { directory: cwd, projectDir: getProjectPath(cwd, params.claudeConfigDir) };
    const fileName = `${claudeSessionId}.jsonl`;
    const inShownFolder = join(worksIn.projectDir, fileName);
    return existsSync(inShownFolder) ? inShownFolder : join(projectDir, fileName);
  };

  return {
    show: (conversation) => {
      const { claudeSessionId } = conversation;
      const transcriptPath = transcriptOf(conversation);
      if (claudeSessionId !== file.claudeSessionId || transcriptPath !== file.transcriptPath) {
        if (claudeSessionId !== file.claudeSessionId) title = null;
        file = { claudeSessionId, transcriptPath };
        void stopTitle();
        stopTitle = followTitle(file);
        params.onShown(file);
      }
      record();
    },
    stop: async () => {
      await stopTitle();
      await writing;
      for (let tries = 0; tries < 2 && !isRecorded(); tries += 1) {
        record();
        await writing;
      }
    },
  };
}
