import { describe, expect, it } from 'vitest';

import { buildSessionReopenOptions } from './sessionReopenOptions';

const START = {
  directory: '/tmp/project',
  machineId: 'machine-1',
  backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
  permissionMode: 'yolo',
  permissionModeUpdatedAt: 100,
} as const;

describe('buildSessionReopenOptions', () => {
  it('asks for the same session with the settings of its last start', () => {
    expect(buildSessionReopenOptions({ spawnOptions: START, sessionId: 'sess-1', vendorResumeId: 'conversation-1' })).toEqual({
      ...START,
      existingSessionId: 'sess-1',
      sessionId: undefined,
      approvedNewDirectoryCreation: true,
      rememberedResume: 'conversation-1',
    });
  });

  it.each([
    ['the one its process reported', 'reported', 'started-with', 'reported'],
    ['the one it was started with', '  ', ' started-with ', 'started-with'],
    ['none', undefined, '   ', null],
  ])('hands over the conversation it remembers, never as a wish: %s', (_case, vendorResumeId, resume, rememberedResume) => {
    const options = buildSessionReopenOptions({ spawnOptions: { ...START, resume }, sessionId: 'sess-1', vendorResumeId });

    expect(options.rememberedResume).toBe(rememberedResume);
    expect(options).not.toHaveProperty('resume');
  });

  it('leaves out what was meant for the earlier start only', () => {
    const options = buildSessionReopenOptions({
      spawnOptions: {
        ...START,
        spawnNonce: 'the-earlier-request',
        sessionId: 'sess-asked-for-back-then',
        pendingFirstInput: { text: 'Do not send this again.', localId: 'spawn-first:nonce' },
        initialTranscriptAfterSeq: 7,
        executionAuthorization: { provenance: 'user_request', requestId: 'message-1' },
        existingSessionAttachPayload: { v: 2, encryptionMode: 'plain' },
      },
      sessionId: 'sess-1',
      vendorResumeId: null,
    });

    expect(options).toEqual({
      ...START,
      existingSessionId: 'sess-1',
      sessionId: undefined,
      approvedNewDirectoryCreation: true,
      rememberedResume: null,
    });
  });
});
