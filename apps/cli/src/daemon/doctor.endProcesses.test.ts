import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createTempDirSync, removeTempDirSync } from '@/testkit/fs/tempDir';

// How a system tells one use of a pid from the next; a test cannot make it reuse one.
const { readFingerprint } = vi.hoisted(() => ({ readFingerprint: vi.fn<(pid: number) => string | null>() }));
vi.mock('@piggercode/cli-common/processInstance', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@piggercode/cli-common/processInstance')>();
  readFingerprint.mockImplementation((pid) => actual.readProcessInstanceFingerprintSync(pid));
  return { ...actual, readProcessInstanceFingerprintSync: readFingerprint };
});

import { endProcesses, findServiceAndSessionProcesses, type ListedProcess } from './doctor';
import { clearProcessSnapshotCacheForTests } from './processSnapshotCache';

describe.skipIf(process.platform === 'win32')('ending the service and its sessions', () => {
  const children: ChildProcess[] = [];
  let dir = '';
  const file = (path: string, content = ''): string => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
    return join(dir, path);
  };
  beforeAll(() => {
    dir = createTempDirSync('piggercode-end-processes-');
    file('versions/1/piggercode');
  });
  afterAll(() => { removeTempDirSync(dir); });

  const runs = "setInterval(() => {}, 1000); console.log('ready');";

  async function start(...args: string[]): Promise<{ child: ChildProcess; pid: number }> {
    const child = spawn(process.execPath, ['--no-warnings', ...args, 'claude', '--started-by', 'daemon'], {
      cwd: dir,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    children.push(child);
    await once(child.stdout!, 'data');
    return { child, pid: child.pid! };
  }
  /** Started the way the service starts a session. */
  const startSession = (script = '') => start(file('versions/1/package-dist/index.mjs', script + runs));

  const listed = async (pid: number): Promise<ListedProcess | undefined> => {
    clearProcessSnapshotCacheForTests();
    return (await findServiceAndSessionProcesses()).find((entry) => entry.pid === pid);
  };
  const isAlive = (child: ChildProcess) => child.exitCode === null && child.signalCode === null;
  const exit = async (child: ChildProcess) => {
    if (isAlive(child)) await once(child, 'exit');
    return { code: child.exitCode, signal: child.signalCode };
  };

  afterEach(() => {
    vi.unstubAllEnvs();
    readFingerprint.mockClear();
    for (const child of children.splice(0)) child.kill('SIGKILL');
  });

  it.each([
    ['belongs to another project', () => [file('other/dist/index.mjs', runs)]],
    ['cannot be found any more', () => [file('gone/dist/index.mjs', `import { rmSync } from 'node:fs'; rmSync(process.argv[1]); ${runs}`)]],
    ['only names an entry of PiggerCode', () => ['-e', runs, file('versions/1/package-dist/index.mjs')]],
  ])('does not list a program that %s', async (_case, args) => {
    const { pid } = await start(...args());
    expect(await listed(pid)).toBeUndefined();
  });

  it('ends a listed session, and gives it the time to end by itself', async () => {
    const { child, pid } = await startSession(
      "process.on('SIGTERM', () => setTimeout(() => process.exit(7), 1_500));",
    );
    const entry = await listed(pid);
    expect(entry?.command).toContain('--started-by daemon');

    expect(await endProcesses([entry!])).toEqual({ ended: [entry], left: [] });
    // Its own exit code: it was not killed while it was still closing.
    expect(await exit(child)).toEqual({ code: 7, signal: null });
  });

  it('leaves a pid alone that belongs to another program by the time it is ended', async () => {
    const { child, pid } = await startSession();
    const entry = await listed(pid);

    expect(await endProcesses([{ ...entry!, fingerprint: 'an earlier program' }])).toMatchObject({ left: [] });
    expect(isAlive(child)).toBe(true);
  });

  it('kills only what is still the listed program after the wait', async () => {
    const { child, pid } = await startSession("process.on('SIGTERM', () => {});");
    const entry = (await listed(pid))!;
    readFingerprint.mockReturnValueOnce(entry.fingerprint).mockReturnValueOnce('the next program');

    await endProcesses([entry], { timeoutMs: 200, pollIntervalMs: 20 });
    expect(isAlive(child)).toBe(true);

    expect(await endProcesses([entry], { timeoutMs: 200, pollIntervalMs: 20 })).toEqual({ ended: [entry], left: [] });
    expect(await exit(child)).toEqual({ code: null, signal: 'SIGKILL' });
  });

  it('says so when it cannot tell whether a pid still belongs to the listed program', async () => {
    const { child, pid } = await startSession();
    const entry = (await listed(pid))!;
    readFingerprint.mockReturnValueOnce(null);

    expect(await endProcesses([entry])).toEqual({
      ended: [],
      left: [{ process: entry, reason: 'could not verify that it is still the same process' }],
    });
    expect(isAlive(child)).toBe(true);
  });

  it('does not list a pid that changed hands while it was being read', async () => {
    const { pid } = await startSession();
    let reads = 0;
    const actual = readFingerprint.getMockImplementation()!;
    readFingerprint.mockImplementation((asked) => asked === pid ? `program ${reads += 1}` : actual(asked));
    try {
      expect(await listed(pid)).toBeUndefined();
      expect(reads).toBe(2);
    } finally {
      readFingerprint.mockImplementation(actual);
    }
  });
});
