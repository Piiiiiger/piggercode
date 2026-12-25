import { describe, expect, it, vi } from 'vitest';
import * as tmp from 'tmp';
import { configuration } from '@/configuration';
import { buildTerminalHostHandleFromAttachmentMetadata } from '@/agent/runtime/terminal/attachmentMetadata';
import { SERVICE_NOT_RUNNING_MESSAGE } from '@/daemon/controlClient';
import { readTerminalAttachmentInfo, writeTerminalAttachmentInfo } from '@/terminal/attachment/terminalAttachmentInfo';

import {
  primeAgentStateForUi,
  reportSessionToDaemonIfRunning,
  persistTerminalAttachmentInfoIfNeeded,
} from '@/agent/runtime/startupSideEffects';
import type { Metadata } from '@/api/types';

const metadataStub = {} as Metadata;

describe('what a session does once it has started', () => {
  it('writes down its tmux window without replacing the exact record of the daemon', async () => {
    const dir = tmp.dirSync({ unsafeCleanup: true });
    const home = Object.getOwnPropertyDescriptor(configuration, 'happyHomeDir')!;
    Object.defineProperty(configuration, 'happyHomeDir', { ...home, value: dir.name });
    const terminal: NonNullable<Metadata['terminal']> = {
      mode: 'tmux', requested: 'tmux', tmux: { target: 'happy:window-1', tmpDir: '/tmp/happy-tmux' },
    };
    const readRecord = async () => await readTerminalAttachmentInfo({ happyHomeDir: dir.name, sessionId: 'started' });
    try {
      await persistTerminalAttachmentInfoIfNeeded({ sessionId: 'started', terminal });
      expect(await readRecord()).toMatchObject({ version: 1, terminal });

      const bound = { ...terminal, tmux: { ...terminal.tmux, target: 'happy:@7' } } as const;
      await writeTerminalAttachmentInfo({
        happyHomeDir: dir.name,
        sessionId: 'started',
        attachmentId: 'window-of-the-daemon',
        handle: buildTerminalHostHandleFromAttachmentMetadata(bound)!,
        terminal: bound,
      });
      await persistTerminalAttachmentInfoIfNeeded({ sessionId: 'started', terminal });
      expect(await readRecord()).toMatchObject({ version: 2, attachmentId: 'window-of-the-daemon', terminal: bound });
    } finally {
      Object.defineProperty(configuration, 'happyHomeDir', home);
      dir.removeCallback();
    }
  });

  it('does not emit unhandledRejection when priming agent state fails', async () => {
    const onUnhandled = vi.fn();
    process.on('unhandledRejection', onUnhandled);
    try {
      const session = {
        updateAgentState: async () => {
          throw new Error('updateAgentState failed');
        },
      };

      primeAgentStateForUi(session as any, '[Test]');

      // Give Node a chance to surface an unhandled rejection if one was created.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(onUnhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('retries transient daemon-unavailable errors and succeeds', async () => {
    const errors = [
      { error: SERVICE_NOT_RUNNING_MESSAGE },
      { error: 'Request failed: /session-started, HTTP 503 (session_startup_reconciliation_failed)' },
      {},
    ];
    let calls = 0;
    let now = 0;

    await reportSessionToDaemonIfRunning(
      { sessionId: 'session-1', metadata: metadataStub },
      {
        notifyDaemonSessionStartedFn: async () => {
          const next = errors[calls] ?? {};
          calls++;
          return next;
        },
        sleepFn: async (ms) => {
          now += ms;
        },
        nowFn: () => now,
        retryTimeoutMs: 1_000,
        retryIntervalMs: 100,
      },
    );

    expect(calls).toBe(3);
  });

  it('retries daemon report when control auth is temporarily out of sync', async () => {
    let calls = 0;
    let now = 0;

    await reportSessionToDaemonIfRunning(
      { sessionId: 'session-2', metadata: metadataStub },
      {
        notifyDaemonSessionStartedFn: async () => {
          calls++;
          return { error: 'Unauthorized' };
        },
        sleepFn: async (ms) => {
          now += ms;
        },
        nowFn: () => now,
        retryTimeoutMs: 1_000,
        retryIntervalMs: 100,
      },
    );

    expect(calls).toBeGreaterThan(1);
  });

  it('gives one attempt ten seconds', async () => {
    const observedTimeouts: Array<number | null | undefined> = [];

    await reportSessionToDaemonIfRunning(
      { sessionId: 'session-3', metadata: metadataStub },
      {
        notifyDaemonSessionStartedFn: async (_sessionId, _metadata, options) => {
          observedTimeouts.push(options?.timeoutMs);
          return {};
        },
      },
    );

    expect(observedTimeouts).toEqual([10_000]);
  });

  it('goes on for 90 seconds while no daemon answers', async () => {
    let calls = 0;
    let now = 0;

    await reportSessionToDaemonIfRunning(
      { sessionId: 'session-4', metadata: metadataStub },
      {
        notifyDaemonSessionStartedFn: async () => {
          calls++;
          return { error: SERVICE_NOT_RUNNING_MESSAGE };
        },
        sleepFn: async (ms) => {
          now += ms;
        },
        nowFn: () => now,
        retryIntervalMs: 30_000,
      },
    );

    // At 0, 30, 60 and 90 seconds, then it stops.
    expect(calls).toBe(4);
  });

  it('does not repeat a report that the daemon refuses for good', async () => {
    let calls = 0;

    await reportSessionToDaemonIfRunning(
      { sessionId: 'session-5', metadata: metadataStub },
      {
        notifyDaemonSessionStartedFn: async () => {
          calls++;
          throw new Error('invalid session metadata');
        },
        sleepFn: async () => {},
      },
    );

    expect(calls).toBe(1);
  });
});
