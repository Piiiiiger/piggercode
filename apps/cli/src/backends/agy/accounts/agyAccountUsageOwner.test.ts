import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AgyAccountUsageReportV1 } from '@piggercode/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  agyAccountMetaFilePath,
  createAgyAccountUsageOwner,
  prepareAgyLoginPlacement,
  readAgyLoginEntry,
  type AgyAccountHome,
} from './agyAccountUsageOwner';
import type { AgyAccountUsageReading } from './readAgyAccountUsageFromStatus';

const dirs: string[] = [];

async function tempPaths() {
  const dir = await mkdtemp(join(tmpdir(), 'agy-account-usage-'));
  dirs.push(dir);
  const defaultHomeDir = join(dir, 'home');
  const accountsDir = join(dir, 'accounts');
  await mkdir(defaultHomeDir);
  return { dir, storePath: join(dir, 'usage.json'), defaultHomeDir, accountsDir };
}

type Paths = Awaited<ReturnType<typeof tempPaths>>;

function ownerAt(paths: Paths, options: Readonly<{
  installed?: boolean;
  probe?: (home: AgyAccountHome) => Promise<AgyAccountUsageReading | null>;
  now?: () => number;
  platform?: NodeJS.Platform;
  isHomeAdopted?: () => Promise<boolean>;
}> = {}) {
  return createAgyAccountUsageOwner({
    storePath: paths.storePath,
    defaultHomeDir: paths.defaultHomeDir,
    accountsDir: paths.accountsDir,
    isAgyInstalled: () => options.installed ?? true,
    isHomeAdopted: options.isHomeAdopted ?? (async () => false),
    platform: options.platform ?? 'linux',
    probe: options.probe ?? (async () => null),
    ...(options.now ? { now: options.now } : {}),
  });
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function report(
  email: string | null,
  remainingFraction: number,
  observedAtMs: number,
  planTier: string | null = 'pro',
): AgyAccountUsageReportV1 {
  return {
    email,
    planTier,
    observedAtMs,
    meters: [{ meterId: 'gemini-5h', remainingFraction, resetAtMs: 9_000 }],
  };
}

const reading = (email: string, remainingFraction: number): AgyAccountUsageReading => ({
  email,
  planTier: 'pro',
  meters: [{ meterId: 'gemini-5h', remainingFraction, resetAtMs: 9_000 }],
});

describe('createAgyAccountUsageOwner', () => {
  it('lists the real home and each login folder, with no numbers until agy showed them', async () => {
    const paths = await tempPaths();
    await mkdir(join(paths.accountsDir, 'b'), { recursive: true });
    await writeFile(join(paths.accountsDir, 'not-a-folder'), 'x');
    await mkdir(join(paths.accountsDir, '.hidden'));
    await mkdir(join(paths.accountsDir, 'work@example.com'));

    expect(await ownerAt(paths).read()).toEqual([
      { accountId: 'default', email: null, planTier: null, observedAtMs: null, meters: [] },
      { accountId: 'b', email: null, planTier: null, observedAtMs: null, meters: [] },
    ]);
  });

  it('lists no separate login off Linux, where a separate home does not separate a keyring', async () => {
    const paths = await tempPaths();
    await mkdir(join(paths.accountsDir, 'b'), { recursive: true });
    const probe = vi.fn(async (_home: AgyAccountHome) => reading('b@example.com', 0.25));
    const owner = ownerAt(paths, { platform: 'darwin', probe });
    expect((await owner.read()).map((account) => account.accountId)).toEqual(['default']);
    await expect(owner.refresh('b')).resolves.toBe(false);
    expect(probe).not.toHaveBeenCalled();
  });

  it('still shows the real home\'s login when the logins folder cannot be read', async () => {
    const paths = await tempPaths();
    await writeFile(paths.accountsDir, 'not a folder');
    const owner = ownerAt(paths);
    await owner.record(report('one@example.com', 0.9, 1_000));
    expect((await owner.read()).map((account) => account.email)).toEqual(['one@example.com']);
  });

  it('lists no login on a machine without agy', async () => {
    expect(await ownerAt(await tempPaths(), { installed: false }).read()).toEqual([]);
  });

  it('keeps a session\'s reading on the real home\'s login across a restart', async () => {
    const paths = await tempPaths();
    const owner = ownerAt(paths);
    await owner.record(report('one@example.com', 0.9, 1_000));
    await owner.record(report('one@example.com', 0.8, 3_000));
    const before = await owner.read();
    expect(before.map((account) => [account.accountId, account.email, account.meters[0]?.remainingFraction]))
      .toEqual([['default', 'one@example.com', 0.8]]);

    expect(await ownerAt(paths).read()).toEqual(before);
  });

  it('saves only the login, its account, plan, limits and when they were seen', async () => {
    const paths = await tempPaths();
    await ownerAt(paths).record(report('one@example.com', 0.9, 1_000));
    const [account] = JSON.parse(await readFile(paths.storePath, 'utf8')).accounts;
    expect(Object.keys(account).sort()).toEqual(['accountId', 'email', 'meters', 'observedAtMs', 'planTier']);
    expect(account.accountId).toBe('default');
  });

  it('does not let a late older reading replace a newer one', async () => {
    const owner = ownerAt(await tempPaths());
    await owner.record(report('one@example.com', 0.5, 2_000));
    await owner.record(report('one@example.com', 0.9, 1_000));
    expect((await owner.read())[0]?.meters[0]?.remainingFraction).toBe(0.5);
  });

  it('keeps the account and plan when a later reading does not say them', async () => {
    const owner = ownerAt(await tempPaths());
    await owner.record(report('one@example.com', 0.9, 1_000, 'pro'));
    await owner.record(report(null, 0.8, 2_000, null));
    const [account] = await owner.read();
    expect(account).toMatchObject({ email: 'one@example.com', planTier: 'pro' });
    expect(account?.meters[0]?.remainingFraction).toBe(0.8);
  });

  it('does not give another Google account signed in here the old one\'s plan', async () => {
    const owner = ownerAt(await tempPaths());
    await owner.record(report('pro@example.com', 0.9, 1_000, 'pro'));
    await owner.record(report('free@example.com', 0.8, 2_000, null));
    expect((await owner.read())[0]).toMatchObject({ email: 'free@example.com', planTier: null });
  });

  it('files a report under the login it names, and under the default login when it names none', async () => {
    const paths = await tempPaths();
    await mkdir(join(paths.accountsDir, 'b'), { recursive: true });
    const owner = ownerAt(paths);
    await owner.record(report('one@example.com', 0.9, 1_000));
    await owner.record({ ...report('b@example.com', 0.2, 2_000), accountId: 'b', runnerKey: 'k', childEpoch: 2 });
    const accounts = await owner.read();
    expect(accounts.find((account) => account.accountId === 'default')).toMatchObject({ email: 'one@example.com' });
    expect(accounts.find((account) => account.accountId === 'b')).toMatchObject({
      email: 'b@example.com',
      meters: [{ meterId: 'gemini-5h', remainingFraction: 0.2 }],
    });
  });

  it('drops a report for a login that is not there any more, so a late report cannot bring it back', async () => {
    const paths = await tempPaths();
    const owner = ownerAt(paths);
    await owner.record({ ...report('gone@example.com', 0.2, 2_000), accountId: 'gone' });
    await mkdir(join(paths.accountsDir, 'gone'), { recursive: true });
    expect((await owner.read()).find((account) => account.accountId === 'gone')).toMatchObject({ observedAtMs: null, meters: [] });
  });

  it('refresh starts agy once on that login\'s home and leaves the others alone', async () => {
    const paths = await tempPaths();
    await mkdir(join(paths.accountsDir, 'b'), { recursive: true });
    const probe = vi.fn(async (_home: AgyAccountHome) => reading('b@example.com', 0.25));
    const owner = ownerAt(paths, { probe, now: () => 5_000 });
    await owner.record(report('one@example.com', 0.9, 1_000));

    await expect(owner.refresh('b')).resolves.toBe(true);

    expect(probe.mock.calls.map(([home]) => home)).toEqual([
      { accountId: 'b', homeDir: await realpath(join(paths.accountsDir, 'b')) },
    ]);
    const accounts = await owner.read();
    expect(accounts.map((account) => [account.accountId, account.email, account.observedAtMs])).toEqual([
      ['default', 'one@example.com', 1_000],
      ['b', 'b@example.com', 5_000],
    ]);
  });

  it('refreshes the real home\'s login in the real home', async () => {
    const paths = await tempPaths();
    const probe = vi.fn(async (_home: AgyAccountHome) => reading('one@example.com', 0.5));
    await expect(ownerAt(paths, { probe }).refresh('default')).resolves.toBe(true);
    expect(probe.mock.calls[0]?.[0]).toEqual({ accountId: 'default', homeDir: paths.defaultHomeDir });
  });

  it('takes a link to a folder as a login', async () => {
    const paths = await tempPaths();
    const elsewhere = join(paths.dir, 'elsewhere');
    await mkdir(elsewhere);
    await mkdir(paths.accountsDir);
    await symlink(elsewhere, join(paths.accountsDir, 'b'));
    const probe = vi.fn(async (_home: AgyAccountHome) => reading('b@example.com', 0.25));
    await ownerAt(paths, { probe }).refresh('b');
    expect(probe.mock.calls[0]?.[0].homeDir).toBe(await realpath(elsewhere));
  });

  it('starts nothing for a login that is not on this machine', async () => {
    const paths = await tempPaths();
    const probe = vi.fn(async (_home: AgyAccountHome) => reading('x@example.com', 0.5));
    const owner = ownerAt(paths, { probe });
    await expect(owner.refresh('../elsewhere')).resolves.toBe(false);
    await expect(owner.refresh('missing')).resolves.toBe(false);
    expect(probe).not.toHaveBeenCalled();
  });

  it('starts agy once for two presses at the same time', async () => {
    const paths = await tempPaths();
    let answer: (value: AgyAccountUsageReading) => void = () => {};
    const probe = vi.fn(() => new Promise<AgyAccountUsageReading>((resolve) => {
      answer = resolve;
    }));
    const owner = ownerAt(paths, { probe });
    const presses = [owner.refresh('default'), owner.refresh('default')];
    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(1));
    answer(reading('one@example.com', 0.5));
    await expect(Promise.all(presses)).resolves.toEqual([true, true]);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('keeps the last numbers when a refresh reads nothing, and can refresh again', async () => {
    const paths = await tempPaths();
    const probe = vi.fn<(home: AgyAccountHome) => Promise<AgyAccountUsageReading | null>>()
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('agy failed'))
      .mockResolvedValue(reading('one@example.com', 0.1));
    const owner = ownerAt(paths, { probe, now: () => 9_000 });
    await owner.record(report('one@example.com', 0.9, 1_000));

    await expect(owner.refresh('default')).resolves.toBe(false);
    await expect(owner.refresh('default')).resolves.toBe(false);
    expect((await owner.read())[0]?.meters[0]?.remainingFraction).toBe(0.9);

    await expect(owner.refresh('default')).resolves.toBe(true);
    expect((await owner.read())[0]?.meters[0]?.remainingFraction).toBe(0.1);
  });

  it('does not lose saved accounts to a read that failed for now', async () => {
    const paths = await tempPaths();
    await mkdir(join(paths.accountsDir, 'b'), { recursive: true });
    const first = ownerAt(paths, { probe: async () => reading('b@example.com', 0.5), now: () => 2_000 });
    await first.refresh('b');
    const saved = await readFile(paths.storePath, 'utf8');
    await rm(paths.storePath);
    await mkdir(paths.storePath); // Reading it now fails with something other than "no file".

    const owner = ownerAt(paths);
    await expect(owner.read()).rejects.toThrow();
    await rm(paths.storePath, { recursive: true });
    await writeFile(paths.storePath, saved);

    await owner.record(report('one@example.com', 0.9, 3_000));
    expect((await owner.read()).map((account) => account.email)).toEqual(['one@example.com', 'b@example.com']);
  });

  it('starts empty from a damaged file, and can record again', async () => {
    const paths = await tempPaths();
    await writeFile(paths.storePath, 'not json');
    const owner = ownerAt(paths);
    expect((await owner.read()).map((account) => account.observedAtMs)).toEqual([null]);
    await owner.record(report('one@example.com', 0.9, 1_000));
    expect((await owner.read())[0]?.email).toBe('one@example.com');
  });
});

describe('the real home joined the logins', () => {
  it("stops listing the real home's own login, and gives its reading to the login it joined as", async () => {
    const paths = await tempPaths();
    let adopted = false;
    const owner = ownerAt(paths, { isHomeAdopted: async () => adopted });
    await owner.record(report('main@example.com', 0.4, 1_000));
    await mkdir(paths.accountsDir);
    await symlink(paths.defaultHomeDir, join(paths.accountsDir, 'a'));
    // Left by an earlier login named `a` that was removed by hand, with its reading still saved.
    await owner.record({ ...report('old@example.com', 0.9, 500, null), accountId: 'a' });

    await owner.takeOverDefault('a', { linkedNow: true });
    adopted = true;

    expect(await owner.read()).toEqual([{ accountId: 'a', ...report('main@example.com', 0.4, 1_000) }]);
    // A late report from a session still on the real home's own login brings nothing back.
    await owner.record(report('main@example.com', 0.1, 2_000));
    expect((await owner.read()).map((account) => account.accountId)).toEqual(['a']);
    expect(await owner.isGone('default')).toBe(true);
  });

  it('tells a login whose folder is gone from one that is there', async () => {
    const paths = await tempPaths();
    const owner = ownerAt(paths);
    await mkdir(join(paths.accountsDir, 'a'), { recursive: true });

    expect(await owner.isGone('a')).toBe(false);
    expect(await owner.isGone('default')).toBe(false);
    await rm(join(paths.accountsDir, 'a'), { recursive: true });
    expect(await owner.isGone('a')).toBe(true);
    expect(await owner.isGone('../a')).toBe(true);
    // A link whose folder is gone is not listed, so it is gone too.
    await symlink(join(paths.dir, 'missing'), join(paths.accountsDir, 'b'));
    expect(await owner.isGone('b')).toBe(true);
  });

  it('drops a leftover reading under a name the real home just took, and keeps the reading of a join finished after a restart', async () => {
    const paths = await tempPaths();
    const owner = ownerAt(paths, { isHomeAdopted: async () => true });
    await mkdir(paths.accountsDir);
    await symlink(paths.defaultHomeDir, join(paths.accountsDir, 'a'));
    await owner.record({ ...report('main@example.com', 0.9, 500, null), accountId: 'a' });

    // Nothing of the real home was known: a restart that finds the link keeps what `a` has.
    await owner.takeOverDefault('a', { linkedNow: false });
    expect((await owner.read())[0]?.email).toBe('main@example.com');
    // A name that was free when it was linked holds only a removed login's leftover.
    await owner.takeOverDefault('a', { linkedNow: true });
    expect(await owner.read()).toEqual([{ accountId: 'a', email: null, planTier: null, observedAtMs: null, meters: [] }]);
  });
});

describe('a removed login', () => {
  it('leaves no reading behind for a later login of the same name', async () => {
    const paths = await tempPaths();
    await mkdir(join(paths.accountsDir, 'a'), { recursive: true });
    const owner = ownerAt(paths, { now: () => 1_000 });
    await owner.recordReading('a', { email: 'old@example.com', planTier: 'Google AI Pro', meters: report(null, 0.5, 1).meters });
    expect((await owner.read()).find((account) => account.accountId === 'a')?.email).toBe('old@example.com');

    await owner.forget('a');

    expect(await ownerAt(paths).read()).toEqual([
      { accountId: 'default', email: null, planTier: null, observedAtMs: null, meters: [] },
      { accountId: 'a', email: null, planTier: null, observedAtMs: null, meters: [] },
    ]);
  });

  it('does not give a login removed while agy read it its reading back', async () => {
    const paths = await tempPaths();
    await mkdir(join(paths.accountsDir, 'a'), { recursive: true });
    let owner!: ReturnType<typeof ownerAt>;
    owner = ownerAt(paths, {
      probe: async () => {
        // The person removes the login while agy shows its limits.
        await rm(join(paths.accountsDir, 'a'), { recursive: true, force: true });
        await owner.forget('a');
        return { email: 'old@example.com', planTier: null, meters: report(null, 0.5, 1).meters };
      },
    });

    await expect(owner.refresh('a')).resolves.toBe(false);
    await mkdir(join(paths.accountsDir, 'a'), { recursive: true });

    expect((await ownerAt(paths).read()).find((account) => account.accountId === 'a'))
      .toEqual({ accountId: 'a', email: null, planTier: null, observedAtMs: null, meters: [] });
  });
});

describe('login priority', () => {
  it('stores a listed login\'s priority, keeps it across new readings and restarts, and omits default 0 on disk', async () => {
    const paths = await tempPaths();
    await mkdir(join(paths.accountsDir, 'a'), { recursive: true });
    await mkdir(join(paths.accountsDir, 'b'), { recursive: true });
    const owner = ownerAt(paths, {
      isHomeAdopted: async () => true,
      probe: async (home) => reading(`${home.accountId}@example.com`, 0.7),
      now: () => 2_000,
    });

    // Priority can be set before any reading exists, and survives readings, refreshes and restarts.
    await expect(owner.setPriority('a', 10)).resolves.toBe(true);
    await expect(owner.setPriority('b', -2)).resolves.toBe(true);
    await expect(owner.setPriority('missing', 5)).resolves.toBe(false);
    await expect(owner.setPriority('../a', 5)).resolves.toBe(false);
    await expect(owner.setPriority('default', 5)).resolves.toBe(false);

    await owner.refresh('a');
    await owner.record({ ...report('b@example.com', 0.5, 3_000), accountId: 'b' });

    expect(await ownerAt(paths, { isHomeAdopted: async () => true }).read()).toEqual([
      expect.objectContaining({ accountId: 'a', email: 'a@example.com', priority: 10 }),
      expect.objectContaining({ accountId: 'b', email: 'b@example.com', priority: -2 }),
    ]);

    // Resetting to 0 omits `priority` in the per-login metadata while keeping its `loginUid` stable; removing clears metadata too.
    const uidBeforeReset = await readAgyLoginEntry(paths.accountsDir, 'a');
    await expect(owner.setPriority('a', 0)).resolves.toBe(true);
    const savedA = JSON.parse(await readFile(agyAccountMetaFilePath(paths.accountsDir, 'a'), 'utf8'));
    expect(savedA.priority).toBeUndefined();
    expect(await readAgyLoginEntry(paths.accountsDir, 'a')).toBe(uidBeforeReset);
    const savedB = JSON.parse(await readFile(agyAccountMetaFilePath(paths.accountsDir, 'b'), 'utf8'));
    expect(savedB.priority).toBe(-2);

    await rm(join(paths.accountsDir, 'b'), { recursive: true });
    await owner.forget('b');
    await mkdir(join(paths.accountsDir, 'b'), { recursive: true });
    expect((await ownerAt(paths, { isHomeAdopted: async () => true }).read()).find((entry) => entry.accountId === 'b')?.priority)
      .toBeUndefined();
  });

  it('isolates replacements across relays and recycled inodes, preserves priority across reauth, and fails closed on write failure', async () => {
    const paths = await tempPaths();
    await mkdir(join(paths.accountsDir, 'a'), { recursive: true });
    await mkdir(join(paths.accountsDir, 'b'), { recursive: true });
    const relayOne = ownerAt(paths, { isHomeAdopted: async () => true });
    const relayTwo = createAgyAccountUsageOwner({
      storePath: join(paths.dir, 'relay-two-usage.json'),
      defaultHomeDir: paths.defaultHomeDir,
      accountsDir: paths.accountsDir,
      isAgyInstalled: () => true,
      isHomeAdopted: async () => true,
      platform: 'linux',
      probe: async () => null,
    });

    // Concurrent first reads across relays are purely read-only and return the exact same deterministic `accountEntry`.
    const [firstEntriesOne, firstEntriesTwo] = await Promise.all([relayOne.readWithEntries(), relayTwo.readWithEntries()]);
    const aliceInitialEntry = firstEntriesOne.find((entry) => entry.accountId === 'a')?.accountEntry;
    expect(aliceInitialEntry).toBeTruthy();
    expect(firstEntriesTwo.find((entry) => entry.accountId === 'a')?.accountEntry).toBe(aliceInitialEntry);

    // Concurrent edits from two relays touch distinct per-login files, so neither overwrites the other.
    await expect(Promise.all([relayOne.setPriority('a', 10, aliceInitialEntry), relayTwo.setPriority('b', 5)])).resolves.toEqual([true, true]);
    await relayOne.recordReading('a', reading('alice@example.com', 0.9));
    expect(await relayOne.read()).toEqual([
      expect.objectContaining({ accountId: 'a', email: 'alice@example.com', priority: 10 }),
      expect.objectContaining({ accountId: 'b', priority: 5 }),
    ]);

    // An older CLI rewriting agy-account-usage.json without `priority` (or with a stray `priority` field) never overrides `.agy-accounts-meta`.
    await writeFile(paths.storePath, JSON.stringify({
      v: 1,
      accounts: [
        { accountId: 'a', email: 'alice@example.com', planTier: null, observedAtMs: 1_000, meters: [] },
        { accountId: 'b', email: 'b@example.com', planTier: null, observedAtMs: 1_000, meters: [], priority: 99 },
      ],
    }));
    await expect(relayTwo.setPriority('b', 0)).resolves.toBe(true);
    expect(await ownerAt(paths, { isHomeAdopted: async () => true }).read()).toEqual([
      expect.objectContaining({ accountId: 'a', email: 'alice@example.com', priority: 10 }),
      { accountId: 'b', email: 'b@example.com', planTier: null, observedAtMs: 1_000, meters: [] },
    ]);

    // In-place re-authentication writes metadata BEFORE rename AND survives concurrent reads BEFORE and AFTER rename.
    const aliceEntry = (await relayOne.readWithEntries()).find((entry) => entry.accountId === 'a')?.accountEntry;
    expect(aliceEntry).toBe(aliceInitialEntry);
    const reauthPending = join(paths.accountsDir, '.adding-reauth');
    await mkdir(reauthPending, { recursive: true });
    const reauthStaged = await prepareAgyLoginPlacement(paths.accountsDir, {
      accountId: 'a',
      pendingPath: reauthPending,
      mode: 'reauth',
    });
    // Concurrent read BEFORE `rename` still sees `a`'s old directory, keeps priority 10 and `aliceEntry`, and overwrites nothing.
    expect((await relayTwo.readWithEntries()).find((entry) => entry.accountId === 'a'))
      .toMatchObject({ accountId: 'a', accountEntry: aliceEntry, priority: 10 });
    // A priority edit saved while reauth is staged (`commit()` has not run yet) survives `commit()`.
    await expect(relayOne.setPriority('a', 15, aliceEntry)).resolves.toBe(true);
    await rm(join(paths.accountsDir, 'a'), { recursive: true });
    const { rename } = await import('node:fs/promises');
    await rename(reauthPending, join(paths.accountsDir, 'a'));
    await reauthStaged.commit();
    expect((await relayTwo.readWithEntries()).find((entry) => entry.accountId === 'a'))
      .toMatchObject({ accountId: 'a', accountEntry: aliceEntry, priority: 15 });
    expect(await readAgyLoginEntry(paths.accountsDir, 'a')).toBe(aliceEntry);
    // Manual refresh bound to a stale `accountEntry` returns `false` without probing.
    await expect(relayOne.refresh('a', 'stale-uid')).resolves.toBe(false);

    // Long symlink targets produce bounded `accountEntry` tokens (`<= 128` chars), and a second relay whose usage file still holds
    // a pre-adoption `default` reading surfaces it under the adopted symlink without needing another migration.
    await mkdir(paths.defaultHomeDir, { recursive: true });
    const longLinkName = 'l';
    await symlink(paths.defaultHomeDir, join(paths.accountsDir, longLinkName));
    await writeFile(join(paths.dir, 'relay-two-usage.json'), JSON.stringify({
      v: 1,
      accounts: [{ accountId: 'default', email: 'adopted@example.com', planTier: 'pro', observedAtMs: 500, meters: [] }],
    }));
    const relayTwoAfterAdoption = createAgyAccountUsageOwner({
      storePath: join(paths.dir, 'relay-two-usage.json'),
      defaultHomeDir: paths.defaultHomeDir,
      accountsDir: paths.accountsDir,
      isAgyInstalled: () => true,
      isHomeAdopted: async () => true,
      platform: 'linux',
      probe: async () => null,
    });
    const adoptedEntry = (await relayTwoAfterAdoption.readWithEntries()).find((entry) => entry.accountId === longLinkName);
    expect(adoptedEntry).toMatchObject({ accountId: longLinkName, email: 'adopted@example.com', planTier: 'pro' });
    expect((adoptedEntry?.accountEntry ?? '').length).toBeLessThanOrEqual(128);
    await rm(join(paths.accountsDir, longLinkName), { force: true });

    // Even when a replacement reuses the EXACT SAME directory inode (`pendingPath` = `accountsDir/a` itself), `mode: 'new'`
    // mints a fresh `loginUid` so Relay A drops Alice's stored email/quota, rejects untagged or Alice-tagged reports, and never borrows Alice's email on an email-less report.
    await writeFile(paths.storePath, JSON.stringify({
      v: 1,
      accounts: [{ accountId: 'a', email: 'alice@example.com', planTier: 'pro', observedAtMs: 1_000, meters: [] }],
    }));
    const freshRelayOne = ownerAt(paths, { isHomeAdopted: async () => true });
    const bobPrepared = await prepareAgyLoginPlacement(paths.accountsDir, {
      accountId: 'a',
      pendingPath: join(paths.accountsDir, 'a'),
      mode: 'new',
    });
    expect(bobPrepared.loginUid).not.toBe(aliceEntry);
    // Untagged report from an older runner is rejected on a `fresh` replacement.
    await freshRelayOne.record({ ...report('alice@example.com', 0.2, 8_000), accountId: 'a' });
    expect((await freshRelayOne.read()).find((entry) => entry.accountId === 'a')).toEqual({
      accountId: 'a',
      email: null,
      planTier: null,
      observedAtMs: null,
      meters: [],
    });
    // Email-less report from Bob (`accountEntry: bobPrepared.loginUid`) never borrows Alice's email or plan from the legacy row.
    await freshRelayOne.record({ ...report(null, 0.6, 8_500, null), accountId: 'a', accountEntry: bobPrepared.loginUid });
    expect((await freshRelayOne.read()).find((entry) => entry.accountId === 'a')).toMatchObject({
      accountId: 'a',
      email: null,
      planTier: null,
      observedAtMs: 8_500,
    });
    await expect(freshRelayOne.setPriority('a', 99, aliceEntry)).resolves.toBe(false);
    expect(await freshRelayOne.isGone('a', aliceEntry)).toBe(true);
    expect(await freshRelayOne.isGone('a', bobPrepared.loginUid)).toBe(false);
    await freshRelayOne.record({ ...report('alice@example.com', 0.1, 9_000), accountId: 'a', accountEntry: aliceEntry });
    expect((await freshRelayOne.read()).find((entry) => entry.accountId === 'a')?.email).toBeNull();

    // A delayed `forget('a', { skipMetaDelete: true })` from an earlier removal never deletes a live replacement's metadata or priority.
    await expect(freshRelayOne.setPriority('a', 12, bobPrepared.loginUid)).resolves.toBe(true);
    await freshRelayOne.forget('a', { skipMetaDelete: true });
    expect((await freshRelayOne.readWithEntries()).find((entry) => entry.accountId === 'a'))
      .toMatchObject({ accountId: 'a', accountEntry: bobPrepared.loginUid, priority: 12 });

    // A write failure rejects without poisoning memory or resetting a reauth; and if an older CLI recreates `a` with the same inode
    // (no `.piggercode-uid` marker inside `a`), leftover priority 7 is not inherited.
    const metaFile = agyAccountMetaFilePath(paths.accountsDir, 'a');
    await rm(metaFile, { force: true });
    await mkdir(metaFile, { recursive: true });
    await expect(freshRelayOne.setPriority('a', 7)).rejects.toThrow();
    await expect(prepareAgyLoginPlacement(paths.accountsDir, {
      accountId: 'a',
      pendingPath: join(paths.accountsDir, 'a'),
      mode: 'reauth',
    })).rejects.toThrow();
    await rm(metaFile, { recursive: true });
    await expect(freshRelayOne.setPriority('a', 7)).resolves.toBe(true);
    expect((await freshRelayOne.read()).find((entry) => entry.accountId === 'a')?.priority).toBe(7);
    await rm(join(paths.accountsDir, 'a', '.piggercode-uid'), { force: true });
    expect((await freshRelayOne.read()).find((entry) => entry.accountId === 'a')?.priority).toBeUndefined();
  });
});
