import { describe, expect, it } from 'vitest';

import { DaemonExecutionRunMarkerSchema } from './daemonExecutionRuns.js';

describe('DaemonExecutionRunMarkerSchema', () => {
  it('rejects invalid resumeHandle shapes', () => {
    const parsed = DaemonExecutionRunMarkerSchema.safeParse({
      happyHomeDir: '/tmp/happy',
      pid: 123,
      happySessionId: 'session_1',
      runId: 'run_1',
      callId: 'call_1',
      sidechainId: 'side_1',
      intent: 'plan',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      runClass: 'bounded',
      ioMode: 'request_response',
      retentionPolicy: 'resumable',
      status: 'succeeded',
      startedAtMs: 0,
      updatedAtMs: 1,
      resumeHandle: {
        kind: 'vendor_session.v1',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        // vendorSessionId missing on purpose
      },
    });

    expect(parsed.success).toBe(false);
  });

  it('accepts a valid resumeHandle', () => {
    const parsed = DaemonExecutionRunMarkerSchema.safeParse({
      happyHomeDir: '/tmp/happy',
      pid: 123,
      happySessionId: 'session_1',
      runId: 'run_1',
      callId: 'call_1',
      sidechainId: 'side_1',
      intent: 'plan',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      runClass: 'bounded',
      ioMode: 'request_response',
      retentionPolicy: 'resumable',
      status: 'succeeded',
      startedAtMs: 0,
      updatedAtMs: 1,
      resumeHandle: {
        kind: 'vendor_session.v1',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        vendorSessionId: 'vendor-session-123',
      },
    });

    expect(parsed.success).toBe(true);
  });

  it.each([
    {
      intent: 'voice_agent',
      resumeHandle: {
        kind: 'voice_agent_sessions.v1',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        chatVendorSessionId: 'chat_1',
        commitVendorSessionId: 'commit_1',
      },
    },
    { intent: 'memory_hints', resumeHandle: null },
  ])('reads the marker of a $intent run that an older program left', ({ intent, resumeHandle }) => {
    expect(DaemonExecutionRunMarkerSchema.parse({
      happyHomeDir: '/tmp/happy',
      pid: 123,
      happySessionId: 'session_1',
      runId: 'run_1',
      callId: 'call_1',
      sidechainId: 'side_1',
      intent,
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      runClass: 'long_lived',
      ioMode: 'streaming',
      retentionPolicy: 'resumable',
      status: 'running',
      startedAtMs: 0,
      updatedAtMs: 1,
      resumeHandle,
    })).toMatchObject({ intent, resumeHandle });
  });

  it('accepts legacy backendId fields in markers and resume handles', () => {
    const parsed = DaemonExecutionRunMarkerSchema.safeParse({
      happyHomeDir: '/tmp/happy',
      pid: 123,
      happySessionId: 'session_1',
      runId: 'run_1',
      callId: 'call_1',
      sidechainId: 'side_1',
      intent: 'plan',
      backendId: 'codex',
      runClass: 'bounded',
      ioMode: 'request_response',
      retentionPolicy: 'resumable',
      status: 'succeeded',
      startedAtMs: 0,
      updatedAtMs: 1,
      resumeHandle: {
        kind: 'vendor_session.v1',
        backendId: 'codex',
        vendorSessionId: 'vendor-session-123',
      },
    });

    expect(parsed.success).toBe(true);
    if (!parsed.success) {
      throw parsed.error;
    }
    expect(parsed.data.backendTarget).toEqual({ kind: 'builtInAgent', agentId: 'codex' });
    expect(parsed.data.resumeHandle).toMatchObject({
      kind: 'vendor_session.v1',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      vendorSessionId: 'vendor-session-123',
    });
  });
});
