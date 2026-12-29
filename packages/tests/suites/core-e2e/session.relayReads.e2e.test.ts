import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { hasCommand, skipWithout } from '@/testkit/machineNeeds';

import { startClaudeDaemon, type ClaudeDaemon } from '../../src/testkit/daemon/claudeDaemon';
import { askDaemon, listDaemonSessions } from '../../src/testkit/daemon/controlServerClient';
import {
  startHttpRequestRecordingProxy,
  type HttpRequestRecordingProxy,
  type RecordedHttpProxyRequest,
} from '../../src/testkit/httpRequestRecordingProxy';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });
const READS_AT_ONCE = 2;

const isSessionRead = ({ method, path }: RecordedHttpProxyRequest) => method === 'GET' && /^\/v2\/sessions\/[^/?]+(?:\?|$)/.test(path);
const isChangesRead = ({ method, path }: RecordedHttpProxyRequest) => method === 'GET' && path.startsWith('/v2/changes');

/** What a computer with sessions asks its relay for, counted between the two. */
describe.skipIf(skipWithout({ tmux: hasCommand('tmux') }))('core e2e: what sessions read from the relay', () => {
  let relay: StartedServer | null = null;
  let proxy: HttpRequestRecordingProxy | null = null;
  let claude: ClaudeDaemon;
  let directory: string;
  const sessionIds: string[] = [];

  beforeAll(async () => {
    const testDir = run.testDir('session-relay-reads');
    directory = join(testDir, 'workspace');
    await mkdir(directory);
    relay = await startServerLight({ testDir, dbProvider: 'sqlite' });
    proxy = await startHttpRequestRecordingProxy({
      targetBaseUrl: relay.baseUrl,
      delayRequestMs: (request) => isSessionRead(request) ? 300 : 0,
    });
    claude = await startClaudeDaemon({
      testDir,
      relayUrl: proxy.baseUrl,
      env: { PIGGERCODE_DAEMON_REATTACH_CATCHUP_CONCURRENCY: String(READS_AT_ONCE) },
    });
    for (let index = 0; index < 4; index += 1) sessionIds.push(await claude.startSession({ directory }));
  }, 300_000);

  afterAll(async () => {
    await claude?.stop();
    await proxy?.stop();
    await relay?.stop();
  }, 60_000);

  it('becomes nothing while they are idle', async () => {
    let reads = -1;
    let since = 0;
    await waitFor(() => {
      const now = proxy!.count((request) => isSessionRead(request) || isChangesRead(request));
      if (now !== reads) {
        reads = now;
        since = Date.now();
      }
      return Date.now() - since > 12_000;
    }, { timeoutMs: 60_000, intervalMs: 250, context: 'twelve seconds without a read' });
  }, 120_000);

  it('is read a few at a time when they are all opened again at once', async () => {
    const daemon = claude.daemon.state;
    await Promise.all(sessionIds.map(async (sessionId) => await askDaemon(daemon, '/stop-session', { sessionId })));
    await waitFor(async () => (await listDaemonSessions(daemon)).length === 0, { timeoutMs: 30_000, context: 'the sessions ended' });
    proxy!.clear();

    const opened = await Promise.all(sessionIds.map(async (existingSessionId) => await claude.startSession({ directory, existingSessionId })));

    expect(opened).toEqual(sessionIds);
    expect((await listDaemonSessions(daemon)).map((session) => session.happySessionId).sort()).toEqual([...sessionIds].sort());
    expect(proxy!.count(isSessionRead)).toBeGreaterThanOrEqual(sessionIds.length);
    expect(proxy!.maxConcurrent(isSessionRead)).toBeLessThanOrEqual(READS_AT_ONCE);
  }, 240_000);
});
