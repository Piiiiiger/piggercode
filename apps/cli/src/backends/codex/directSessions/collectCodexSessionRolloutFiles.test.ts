import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

const readdirMock = vi.hoisted(() => vi.fn());

vi.mock('node:fs/promises', async () => {
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  return {
    ...actual,
    readdir: (...args: Parameters<typeof actual.readdir>) => readdirMock(...args),
  };
});

import { collectCodexSessionRolloutFiles, findCodexThreadByIdPrefix } from './collectCodexSessionRolloutFiles';

describe('collectCodexSessionRolloutFiles', () => {
  beforeEach(async () => {
    readdirMock.mockReset();
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    readdirMock.mockImplementation(actual.readdir);
  });

  it('collects rollout files from date-derived day directories without reading the sessions root', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-rollout-fast-'));
    const remoteSessionId = '019c5b0c-b765-72e0-b799-6eca4714a46b';
    const dayDir = join(codexHome, 'sessions', '2026', '02', '14');
    await mkdir(dayDir, { recursive: true });
    await writeFile(
      join(dayDir, `rollout-2026-02-14T08-28-05-${remoteSessionId}.jsonl`),
      '{"event":"one"}\n',
      'utf8',
    );
    await writeFile(
      join(dayDir, `rollout-2026-02-14T12-45-10-${remoteSessionId}.jsonl`),
      '{"event":"two"}\n',
      'utf8',
    );

    readdirMock.mockImplementation(async (dir, options) => {
      const dirPath = String(dir);
      if (dirPath === join(codexHome, 'sessions') || dirPath === join(codexHome, 'archived_sessions')) {
        throw Object.assign(new Error('root scan disabled for fast-path test'), { code: 'EACCES' });
      }
      const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
      return actual.readdir(dir, options as any);
    });

    const files = await collectCodexSessionRolloutFiles({ codexHome, remoteSessionId });

    expect(files.map((file) => file.fileRelPath)).toEqual([
      `sessions/2026/02/14/rollout-2026-02-14T08-28-05-${remoteSessionId}.jsonl`,
      `sessions/2026/02/14/rollout-2026-02-14T12-45-10-${remoteSessionId}.jsonl`,
    ]);
  });

  it('falls back to recursive scanning for non timestamp-derived session ids', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-rollout-fallback-'));
    const remoteSessionId = 'legacy-session-id';
    const nestedDir = join(codexHome, 'sessions', 'custom', 'tree');
    await mkdir(nestedDir, { recursive: true });
    await writeFile(
      join(nestedDir, `rollout-2026-02-14T08-28-05-${remoteSessionId}.jsonl`),
      '{"event":"legacy"}\n',
      'utf8',
    );

    const files = await collectCodexSessionRolloutFiles({ codexHome, remoteSessionId });

    expect(files.map((file) => file.fileRelPath)).toEqual([
      `sessions/custom/tree/rollout-2026-02-14T08-28-05-${remoteSessionId}.jsonl`,
    ]);
  });

  it('does not treat a filename containing the id as a rollout for that id', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-rollout-exact-match-'));
    const remoteSessionId = 'legacy-session-id';
    const sessionsDir = join(codexHome, 'sessions');
    await mkdir(sessionsDir, { recursive: true });
    const target = join(sessionsDir, `rollout-2026-02-14T08-28-05-${remoteSessionId}.jsonl`);
    const decoy = join(sessionsDir, `rollout-2026-02-14T08-28-06-other-${remoteSessionId}-suffix.jsonl`);
    await writeFile(target, '{"event":"target"}\n', 'utf8');
    await writeFile(decoy, '{"event":"decoy"}\n', 'utf8');

    const files = await collectCodexSessionRolloutFiles({ codexHome, remoteSessionId });

    expect(files.map((file) => file.filePath)).toEqual([target]);
  });

  it('collects a rollout by its metadata id when the filename uses an opaque suffix', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-rollout-metadata-id-'));
    const metadataId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    const sessionsDir = join(codexHome, 'sessions', 'custom');
    await mkdir(sessionsDir, { recursive: true });
    const target = join(sessionsDir, 'rollout-2026-02-14T08-28-05-legacy-session-id.jsonl');
    await writeFile(target, JSON.stringify({ type: 'session_meta', payload: { id: metadataId } }) + '\n{"event":"target"}\n', 'utf8');

    const files = await collectCodexSessionRolloutFiles({ codexHome, remoteSessionId: metadataId });

    expect(files.map((file) => file.filePath)).toEqual([target]);
  });

  it('matches UUID rollout identities case-insensitively', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-rollout-uuid-case-'));
    const metadataId = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
    const sessionsDir = join(codexHome, 'sessions');
    await mkdir(sessionsDir, { recursive: true });
    const target = join(sessionsDir, `rollout-2026-02-14T08-28-05-${metadataId}.jsonl`);
    await writeFile(target, '{"event":"target"}\n', 'utf8');

    const files = await collectCodexSessionRolloutFiles({ codexHome, remoteSessionId: metadataId.toUpperCase() });

    expect(files.map((file) => file.filePath)).toEqual([target]);
  });
});

describe('findCodexThreadByIdPrefix', () => {
  // What Codex's window title shows of an id: its first characters, then "...".
  const THREAD = '019c5b0c-b765-72e0-b799-6eca4714a46b';
  const PREFIX = '019c5b0c-b765-72e0-b799-6eca4';

  async function homeWith(...names: string[]): Promise<string> {
    const codexHome = await mkdtemp(join(tmpdir(), 'codex-thread-prefix-'));
    const dayDir = join(codexHome, 'sessions', '2026', '02', '14');
    await mkdir(dayDir, { recursive: true });
    await Promise.all(names.map((name) => writeFile(join(dayDir, name), '{}\n', 'utf8')));
    return codexHome;
  }

  beforeEach(async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    readdirMock.mockReset();
    readdirMock.mockImplementation(actual.readdir);
  });

  it('finds the conversation a cut id belongs to, also when it has several files', async () => {
    const codexHome = await homeWith(
      `rollout-2026-02-14T08-28-05-${THREAD}.jsonl`,
      `rollout-2026-02-14T12-45-10-${THREAD}_019c5bf7-0000-7000-8000-000000000001.jsonl`,
      'rollout-2026-02-14T08-30-00-019c5b0e-0000-7000-8000-000000000002.jsonl',
    );
    expect(await findCodexThreadByIdPrefix({ codexHome, idPrefix: PREFIX.toUpperCase() })).toMatchObject({ threadId: THREAD });
  });

  it('finds a conversation however long ago it began', async () => {
    const codexHome = await homeWith(`rollout-2026-02-14T08-28-05-${THREAD}.jsonl`);
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2028-03-01T00:00:00Z') });
    try {
      expect(await findCodexThreadByIdPrefix({ codexHome, idPrefix: PREFIX })).toMatchObject({ threadId: THREAD });
    } finally {
      vi.useRealTimers();
    }
  });

  it('finds none while Codex has written none, or when two conversations share the cut id', async () => {
    const empty = await homeWith();
    expect(await findCodexThreadByIdPrefix({ codexHome: empty, idPrefix: PREFIX })).toBeNull();
    // Only the days the id can be from are read, never the whole history.
    expect(readdirMock.mock.calls.map(([dir]) => String(dir))).not.toContain(join(empty, 'sessions'));

    const twins = await homeWith(
      `rollout-2026-02-14T08-28-05-${THREAD}.jsonl`,
      'rollout-2026-02-14T08-28-06-019c5b0c-b765-72e0-b799-6eca4fffffff.jsonl',
    );
    expect(await findCodexThreadByIdPrefix({ codexHome: twins, idPrefix: PREFIX })).toBeNull();
  });
});
