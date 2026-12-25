import { truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { withTempDir } from '@/testkit/fs/tempDir';

import { readCodexSessionMetaFromRollout } from '../rolloutDiscovery';

describe('readCodexSessionMetaFromRollout', () => {
    it('reads session_meta from a huge sparse rollout file without loading the entire file', async () => {
        await withTempDir('codex-sessions-huge-', async (dir) => {
            const filePath = join(dir, 'rollout-2026-02-04T00-00-00-huge.jsonl');
            await writeFile(filePath, `${JSON.stringify({
                timestamp: '2026-02-04T12:00:00.000Z',
                type: 'session_meta',
                payload: { id: 'huge', timestamp: '2026-02-04T12:00:00.000Z', cwd: '/work/project' },
            })}\n`);
            await truncate(filePath, 2_500_000_000);

            await expect(readCodexSessionMetaFromRollout(filePath)).resolves.toMatchObject({ id: 'huge', cwd: '/work/project' });
        });
    });

    it('reads nothing from a rollout that does not start with session_meta', async () => {
        await withTempDir('codex-sessions-other-', async (dir) => {
            const filePath = join(dir, 'rollout-2026-02-04T00-00-00-other.jsonl');
            await writeFile(filePath, `${JSON.stringify({ type: 'event_msg', payload: { type: 'task_started' } })}\n`);

            await expect(readCodexSessionMetaFromRollout(filePath)).resolves.toBeNull();
        });
    });
});
