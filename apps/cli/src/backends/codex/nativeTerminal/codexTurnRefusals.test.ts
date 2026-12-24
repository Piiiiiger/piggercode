import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it, vi } from 'vitest';

import { createCodexRefusalReader } from './codexTurnRefusals';

/** The disk: which looks at the size of a conversation's file fail. */
const disk = vi.hoisted(() => ({ looks: 0, failingLook: 0 }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    stat: async (...args: Parameters<typeof actual.stat>) => {
      if (String(args[0]).endsWith('.jsonl') && (disk.looks += 1) === disk.failingLook) throw new Error('EIO: i/o error, stat');
      return await actual.stat(...args);
    },
  };
});

const THREAD = '01a1c03e-91d3-7dc3-a965-9f0c6ff6e973';

it.each([1, 2])('finds a refusal at the next look when the disk failed at look %i of this one, with nothing written since', async (failingLook) => {
  const codexHome = await mkdtemp(join(tmpdir(), 'codex-refusals-'));
  try {
    const day = join(codexHome, 'sessions', '2026', '11', '10');
    await mkdir(day, { recursive: true });
    const refusedAtMs = Date.now();
    await writeFile(join(day, `rollout-2026-11-10T09-00-00-${THREAD}.jsonl`), `${JSON.stringify({
      timestamp: new Date(refusedAtMs).toISOString(),
      type: 'event_msg',
      payload: { type: 'task_complete', error: { message: 'You’ve hit your usage limit.', codex_error_info: 'usage_limit_exceeded' } },
    })}\n`);
    const readLastRefusal = createCodexRefusalReader({ codexHome, threadId: THREAD });

    Object.assign(disk, { looks: 0, failingLook });
    expect(await readLastRefusal()).toBeNull();
    expect(await readLastRefusal()).toBe(refusedAtMs);
  } finally {
    await rm(codexHome, { recursive: true, force: true });
  }
});
