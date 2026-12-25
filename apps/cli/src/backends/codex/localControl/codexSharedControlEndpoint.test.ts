import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { withTempDir } from '@/testkit/fs/tempDir';

import { readCodexSharedControlEndpoint } from './codexSharedControlEndpoint';

/** The file a Codex chat of an older version (up to 0.3.83) published for `piggercode attach`. */
async function writeOlderCodexChatEndpointFile(happyHomeDir: string, sessionId: string, content: unknown): Promise<void> {
  const directory = join(happyHomeDir, 'codex', 'shared-control', 'sessions');
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, `${encodeURIComponent(sessionId)}.json`), JSON.stringify(content));
}

describe('codexSharedControlEndpoint', () => {
  it('reads the endpoint an older chat published for this session', async () => {
    await withTempDir('happier-codex-shared-endpoint-', async (happyHomeDir) => {
      const sessionId = 'session/with-special-characters';
      const endpoint = {
        version: 1,
        sessionId,
        endpoint: 'unix:///tmp/happier-codex/private/app-server.sock',
        updatedAt: 1,
      };
      await writeOlderCodexChatEndpointFile(happyHomeDir, sessionId, endpoint);

      await expect(readCodexSharedControlEndpoint({ happyHomeDir, sessionId })).resolves.toEqual(endpoint);
    });
  });

  it('takes no endpoint from a missing file or from the file of another session', async () => {
    await withTempDir('happier-codex-shared-endpoint-', async (happyHomeDir) => {
      await writeOlderCodexChatEndpointFile(happyHomeDir, 'session-1', {
        version: 1, sessionId: 'session-2', endpoint: 'unix:///tmp/other.sock', updatedAt: 1,
      });

      await expect(readCodexSharedControlEndpoint({ happyHomeDir, sessionId: 'session-1' })).resolves.toBeNull();
      await expect(readCodexSharedControlEndpoint({ happyHomeDir, sessionId: 'session-3' })).resolves.toBeNull();
    });
  });
});
