import {
  buildHappierReplayPromptFromDialog,
  PIGGERCODE_REPLAY_SEED_DISPATCH_RESERVED_CHARS,
  type HappierReplayStrategy,
} from '@piggercode/agents';
import type { LlmTaskRunnerConfigV1 } from '@piggercode/protocol';

import type { Credentials } from '@/persistence';
import { resolveCliFeatureDecision } from '@/features/featureDecisionService';

import { hydrateVoiceReplayDialogFromTranscript } from './hydrateVoiceReplayDialogFromTranscript';
import { runReplaySummaryForDialog } from './summary/runReplaySummaryForDialog';

/**
 * What a voice run is told about the earlier voice session it picks up: that session's turns, and
 * a summary when the strategy asks for one. `null` when the earlier session has nothing to carry
 * over or was not found; a refused sign-in throws.
 */
export async function resolveReplaySeedDraft(params: Readonly<{
  credentials: Credentials;
  cwd: string;
  previousSessionId: string;
  transcriptEpoch: number;
  strategy: HappierReplayStrategy;
  recentMessagesCount: number;
  maxSeedChars: number;
  /** How many of the newest transcript rows are read (the server caps one request at 500). */
  candidateLimit: number;
  summaryRunner?: LlmTaskRunnerConfigV1 | null;
}>): Promise<string | null> {
  const hydrated = await hydrateVoiceReplayDialogFromTranscript({
    credentials: params.credentials,
    previousSessionId: params.previousSessionId,
    transcriptEpoch: params.transcriptEpoch,
    limit: params.candidateLimit,
  });
  if (!hydrated || hydrated.dialog.length === 0) return null;

  const summaryText = await (async () => {
    if (params.strategy !== 'summary_plus_recent') return null;
    const hydratedSynopsis = typeof hydrated.synopsisText === 'string' ? hydrated.synopsisText.trim() : '';
    if (hydratedSynopsis) return hydratedSynopsis;

    if (params.summaryRunner && resolveCliFeatureDecision({ featureId: 'execution.runs', env: process.env }).state === 'enabled') {
      try {
        const generated = await runReplaySummaryForDialog({
          cwd: params.cwd,
          parentSessionId: params.previousSessionId,
          runner: params.summaryRunner,
          dialog: hydrated.dialog,
        });
        const trimmed = typeof generated === 'string' ? generated.trim() : '';
        if (trimmed) return trimmed;
      } catch {
        // Best-effort only.
      }
    }

    return null;
  })();

  const seedDraft = buildHappierReplayPromptFromDialog({
    previousSessionId: params.previousSessionId,
    strategy: summaryText ? 'summary_plus_recent' : 'recent_messages',
    recentMessagesCount: params.recentMessagesCount,
    summaryText,
    dialog: hydrated.dialog,
    maxPromptChars: params.maxSeedChars,
    reservedChars: PIGGERCODE_REPLAY_SEED_DISPATCH_RESERVED_CHARS,
  }).trim();
  return seedDraft || null;
}
