import type { SpawnSessionOptions } from '@/rpc/handlers/registerSessionHandlers';

/**
 * A start's options without what counts for that one start only: its place in the transcript, its first message, its
 * permission to run and the conversation it was to open. A later start that repeated them would replay messages the
 * agent has already worked through, or put the session back into a conversation it has left.
 */
export function withoutOneShotStartFields(options: SpawnSessionOptions): SpawnSessionOptions {
  const {
    initialTranscriptAfterSeq: _initialTranscriptAfterSeq,
    executionAuthorization: _executionAuthorization,
    pendingFirstInput: _pendingFirstInput,
    existingSessionAttachPayload: _existingSessionAttachPayload,
    resume: _resume,
    rememberedResume: _rememberedResume,
    ...durableOptions
  } = options;
  return durableOptions;
}

function trimmedOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * The request with which the daemon opens a session again by itself: after its process died, to put it on another
 * account or on the current program. The conversation the daemon remembers goes along as `rememberedResume`, never as a
 * wish (`resume`), because the session may have moved to another one since; its metadata at the relay decide.
 */
export function buildSessionReopenOptions(params: Readonly<{
  spawnOptions: SpawnSessionOptions;
  sessionId: string;
  vendorResumeId: string | null | undefined;
}>): SpawnSessionOptions {
  // A new start, not a retry of the request this session once came from.
  const { spawnNonce: _spawnNonce, ...durableOptions } = withoutOneShotStartFields(params.spawnOptions);
  return {
    ...durableOptions,
    existingSessionId: params.sessionId,
    sessionId: undefined,
    approvedNewDirectoryCreation: true,
    rememberedResume: trimmedOrNull(params.vendorResumeId) ?? trimmedOrNull(params.spawnOptions.resume),
  };
}
