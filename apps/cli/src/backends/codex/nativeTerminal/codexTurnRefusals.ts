import { stat } from 'node:fs/promises';
import { join } from 'node:path';

import { readJsonlFileBackwardPage } from '@/api/directSessions/filePaging/jsonlBackwardPager';
import { findCodexRolloutFileById } from '@/backends/codex/utils/codexSessionFiles';
import { isCodexUsageLimitError } from '@/backends/codex/utils/readCodexProviderErrorRecord';
import { logger } from '@/ui/logger';

const PAGE_MAX_BYTES = 256 * 1024;
// Codex writes the type of a record as it is: a line without this neither begins nor ends a turn, and is not parsed.
const TURN_RECORD_MARKER = Buffer.from('"task_');

/**
 * Tells when the last turn of a conversation was refused because the account has nothing left; null when it was not. Codex
 * (0.167.0–0.180.0) keeps the error a turn ended with in the conversation's rollout file, with one code for a used-up plan,
 * a workspace without credits and a reached spend cap, whatever its screen says of them.
 */
export function createCodexRefusalReader(params: Readonly<{
  codexHome: string;
  threadId: string;
}>): () => Promise<number | null> {
  let rolloutPath: string | null = null;
  let lastRead: Readonly<{ size: number; refusedAtMs: number | null }> | null = null;
  let failure: string | null = null;
  // The next look tries again.
  const fail = (message: string): null => {
    if (message !== failure) logger.infoFile('[codex-terminal] Could not read how the last turn ended', message);
    failure = message;
    return null;
  };
  return async () => {
    try {
      rolloutPath ??= await findCodexRolloutFileById({
        sessionsRoot: join(params.codexHome, 'sessions'),
        vendorResumeId: params.threadId,
      });
      if (rolloutPath === null) return fail('The conversation has no file');
      const { size } = await stat(rolloutPath);
      if (size !== lastRead?.size) lastRead = { size, refusedAtMs: await readLastTurnRefusal(rolloutPath) };
      failure = null;
      return lastRead.refusedAtMs;
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
  };
}

/** When the last turn in a rollout was refused; null when it was not, or when another one began since. */
async function readLastTurnRefusal(rolloutPath: string): Promise<number | null> {
  let endOffsetBytes: number | null = null;
  for (;;) {
    const page = await readJsonlFileBackwardPage({
      filePath: rolloutPath,
      endOffsetBytes,
      maxBytes: PAGE_MAX_BYTES,
      // The byte page bounds memory; every record takes at least one byte.
      maxItems: PAGE_MAX_BYTES,
      lineFilter: (line) => line.includes(TURN_RECORD_MARKER),
    });
    // The reader gives an empty page for a file it cannot reach.
    if (page.tailOffsetBytes === 0) throw new Error('Nothing of it could be read');
    for (let index = page.items.length - 1; index >= 0; index -= 1) {
      const turn = readTurnRecord(page.items[index]?.value);
      if (turn) return turn.refusedAtMs;
    }
    if (page.reachedStart) return null;
    endOffsetBytes = page.nextEndOffsetBytes;
  }
}

function readTurnRecord(value: unknown): Readonly<{ refusedAtMs: number | null }> | null {
  if (!value || typeof value !== 'object') return null;
  const { timestamp, type, payload } = value as Record<string, unknown>;
  const event = type === 'event_msg' && payload && typeof payload === 'object' ? (payload as Record<string, unknown>).type : null;
  if (event === 'task_started') return { refusedAtMs: null };
  if (event !== 'task_complete') return null;
  const endedAtMs = typeof timestamp === 'string' ? Date.parse(timestamp) : Number.NaN;
  return { refusedAtMs: isCodexUsageLimitError(payload) && Number.isFinite(endedAtMs) ? endedAtMs : null };
}
