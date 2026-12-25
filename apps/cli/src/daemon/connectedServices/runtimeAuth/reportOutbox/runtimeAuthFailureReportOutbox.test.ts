import { createHash } from 'node:crypto';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { withTempDir } from '@/testkit/fs/tempDir';
import {
  readRuntimeAuthFailureReportOutboxItems,
  removeRuntimeAuthFailureReportOutboxItem,
  removeRuntimeAuthFailureReportOutboxItemsForSession,
} from './runtimeAuthFailureReportOutbox';

/** A report as a chat of an older version (up to 0.3.83) keeps it until the daemon has taken it. */
async function writeOlderChatReport(
  outboxDir: string,
  params: Readonly<{ fileId: string; reportKey: string; sessionId: string; createdAtMs: number }>,
): Promise<void> {
  await writeFile(join(outboxDir, `${params.fileId}.json`), JSON.stringify({
    schemaVersion: 1,
    fileId: params.fileId,
    reportKey: params.reportKey,
    reportId: `runtime-auth-report:${params.fileId}`,
    sessionId: params.sessionId,
    switchesThisTurn: 1,
    classification: {
      kind: 'usage_limit',
      limitCategory: 'usage_limit',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'codex-group',
      resetsAtMs: 1_700_000_100_000,
      retryAfterMs: 60_000,
      quotaScope: 'account',
      planType: 'team',
      rateLimits: null,
      source: 'structured_provider_error',
    },
    attemptCount: 1,
    createdAtMs: params.createdAtMs,
    updatedAtMs: params.createdAtMs,
  }), 'utf8');
}

/** Older chats name the file after the hash of the report key. */
function olderChatFile(reportKey: string): Readonly<{ fileId: string; reportKey: string }> {
  return { fileId: `report-${createHash('sha256').update(reportKey).digest('base64url').slice(0, 32)}`, reportKey };
}

describe('runtimeAuthFailureReportOutbox', () => {
  it('reads the reports of older chats, oldest first', async () => {
    await withTempDir('happier-runtime-auth-report-outbox-', async (outboxDir) => {
      await writeOlderChatReport(outboxDir, { fileId: 'report-b', reportKey: 'key-b', sessionId: 'sess_b', createdAtMs: 2_000 });
      await writeOlderChatReport(outboxDir, { fileId: 'report-a', reportKey: 'key-a', sessionId: 'sess_a', createdAtMs: 1_000 });

      const items = await readRuntimeAuthFailureReportOutboxItems({ outboxDir });

      expect(items.map((item) => item.sessionId)).toEqual(['sess_a', 'sess_b']);
      expect(items[0]).toMatchObject({
        reportId: 'runtime-auth-report:report-a',
        classification: { kind: 'usage_limit', serviceId: 'openai-codex', profileId: 'primary', rateLimits: null },
      });
    });
  });

  it('quarantines invalid JSON while listing reports', async () => {
    await withTempDir('happier-runtime-auth-report-outbox-invalid-', async (outboxDir) => {
      await mkdir(outboxDir, { recursive: true });
      await writeFile(join(outboxDir, 'report-invalid.json'), '{ invalid json', 'utf8');

      await expect(readRuntimeAuthFailureReportOutboxItems({ outboxDir })).resolves.toEqual([]);
      const quarantineFiles = await readdir(join(outboxDir, 'quarantine'));
      expect(quarantineFiles.some((entry) => entry.includes('report-invalid'))).toBe(true);
    });
  });

  it('removes the reports of one session without touching other sessions', async () => {
    await withTempDir('happier-runtime-auth-report-outbox-session-', async (outboxDir) => {
      await writeOlderChatReport(outboxDir, { ...olderChatFile('key-superseded'), sessionId: 'sess_superseded', createdAtMs: 1_000 });
      await writeOlderChatReport(outboxDir, { ...olderChatFile('key-other'), sessionId: 'sess_other', createdAtMs: 2_000 });

      await removeRuntimeAuthFailureReportOutboxItemsForSession({ outboxDir, sessionId: 'sess_superseded' });

      const remaining = await readRuntimeAuthFailureReportOutboxItems({ outboxDir });
      expect(remaining.map((item) => item.sessionId)).toEqual(['sess_other']);
    });
  });

  it('keeps removal idempotent when the outbox directory does not exist', async () => {
    await withTempDir('happier-runtime-auth-report-outbox-missing-', async (parentDir) => {
      await expect(removeRuntimeAuthFailureReportOutboxItem({
        outboxDir: join(parentDir, 'not-created'),
        reportKey: 'runtime-auth-failure-report:v1:missing',
      })).resolves.toBeUndefined();
    });
  });
});
