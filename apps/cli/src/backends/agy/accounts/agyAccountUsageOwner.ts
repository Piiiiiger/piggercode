import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, readlink, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import {
  AGY_DEFAULT_ACCOUNT_ID,
  AgyAccountPrioritySchema,
  AgyAccountUsageV1Schema,
  type AgyAccountUsageReportV1,
  type AgyAccountUsageV1,
} from '@piggercode/protocol';
import { z } from 'zod';

import { logger } from '@/ui/logger';
import { withJsonOwnerFileLock } from '@/utils/fs/jsonOwnerFileLock';
import { writeJsonAtomic } from '@/utils/fs/writeJsonAtomic';

import type { AgyAccountUsageReading } from './readAgyAccountUsageFromStatus';

/**
 * A login folder's name reaches synced app settings, so it can be neither an email address nor a path. A folder
 * whose name does not match (a login still being added starts with a dot) is not a login.
 */
export const AGY_LOGIN_FOLDER_NAME = /^[A-Za-z0-9_-]{1,40}$/;

const LOGIN_DIR_UID_MARKER = '.piggercode-uid';

const StoredAccountUsageSchema = AgyAccountUsageV1Schema.extend({
  /** Login-instance token (`loginUid`) when the reading was recorded, so another relay's replacement never inherits it. */
  entryId: z.string().min(1).optional(),
});
const StoredUsageSchema = z.object({ v: z.literal(1), accounts: z.array(StoredAccountUsageSchema) });
type StoredAccountUsage = z.infer<typeof StoredAccountUsageSchema>;

const StoredLoginMetaSchema = z.object({
  v: z.literal(1),
  /** Unique token for this login instance (never mutated by reads). */
  loginUid: z.string().min(1),
  /** Accepted raw filesystem entries (`[currentRaw, pendingRaw]` during reauth rename, `[currentRaw]` otherwise; empty for `default`). */
  rawEntries: z.array(z.string().min(1)),
  /** Directory `rawEntries` whose folder also contains `.piggercode-uid === loginUid`, catching older-CLI `rm -rf && mkdir` inode reuse. */
  stampedEntries: z.array(z.string().min(1)).optional(),
  /** True when minted for a newly placed login, so pre-meta usage rows and untagged older-runner reports cannot attach. */
  fresh: z.boolean().optional(),
  priority: AgyAccountPrioritySchema.optional(),
});
type StoredLoginMeta = z.infer<typeof StoredLoginMetaSchema>;

type ResolvedLoginIdentity = Readonly<{
  loginUid: string;
  priority: number;
  fresh: boolean;
  markerBacked: boolean;
}>;

/** Per-login metadata file path beside `agy-accounts/` (one file per login so concurrent relays never race). */
export function agyAccountMetaFilePath(accountsDir: string, accountId: string): string {
  return join(dirname(accountsDir), '.agy-accounts-meta', `${accountId}.json`);
}

async function readRawPathEntry(targetPath: string): Promise<string | null> {
  const info = await lstat(targetPath).catch(() => null);
  if (!info) return null;
  if (info.isSymbolicLink()) {
    const linkTarget = await readlink(targetPath).catch(() => '');
    const targetDigest = createHash('sha256').update(linkTarget).digest('hex').slice(0, 16);
    return `lnk:${info.dev}:${info.ino}:${targetDigest}`;
  }
  if (info.isDirectory()) return `dir:${info.dev}:${info.ino}`;
  return null;
}

async function readRawLoginEntry(accountsDir: string, accountId: string): Promise<string | null> {
  if (!AGY_LOGIN_FOLDER_NAME.test(accountId) || accountId === AGY_DEFAULT_ACCOUNT_ID) return null;
  return await readRawPathEntry(join(accountsDir, accountId));
}

async function stampDirMarker(dirPath: string, loginUid: string): Promise<void> {
  if ((await readDirMarker(dirPath)) === loginUid) return;
  const markerPath = join(dirPath, LOGIN_DIR_UID_MARKER);
  const tempPath = join(dirPath, `${LOGIN_DIR_UID_MARKER}.${randomUUID()}.tmp`);
  await writeFile(tempPath, `${loginUid}\n`, { mode: 0o600 });
  try {
    await rename(tempPath, markerPath);
  } catch (error) {
    await unlink(tempPath).catch(() => undefined);
    throw error;
  }
}

async function readDirMarker(dirPath: string): Promise<string | null> {
  return await readFile(join(dirPath, LOGIN_DIR_UID_MARKER), 'utf8')
    .then((raw) => raw.trim() || null, () => null);
}

async function readStoredLoginMeta(accountsDir: string, accountId: string): Promise<StoredLoginMeta | null> {
  const raw = await readFile(agyAccountMetaFilePath(accountsDir, accountId), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    logger.infoFile('[agy-accounts] Could not read a login\'s metadata', error.message);
    throw error;
  });
  if (raw === null) return null;
  let saved: unknown = null;
  try {
    saved = JSON.parse(raw);
  } catch {
    // Reported below.
  }
  const parsed = StoredLoginMetaSchema.safeParse(saved);
  if (!parsed.success) {
    logger.infoFile('[agy-accounts] Saved login metadata is damaged: ignoring it');
    return null;
  }
  return parsed.data;
}

async function writeStoredLoginMeta(accountsDir: string, accountId: string, meta: StoredLoginMeta): Promise<void> {
  const filePath = agyAccountMetaFilePath(accountsDir, accountId);
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
  await writeJsonAtomic(filePath, meta);
}

const META_LOCK_WAIT_MS = 10;
const META_LOCK_TIMEOUT_MS = 5_000;
const META_LOCK_STALE_MS = 10_000;
const localMetaLockTurns = new Map<string, Promise<unknown>>();
const heldMetaLocks = new AsyncLocalStorage<ReadonlySet<string>>();

/**
 * Serializes metadata and directory-marker mutations for one `accountId` both within this process (re-entrant only
 * within the same async call chain via `AsyncLocalStorage`) and across relay daemon processes via the canonical
 * `withJsonOwnerFileLock` owner-file lock inside `.agy-accounts-meta/`.
 */
export async function withAgyLoginMetaLock<T>(
  accountsDir: string,
  accountId: string,
  work: () => Promise<T>,
): Promise<T> {
  const lockFile = join(dirname(accountsDir), '.agy-accounts-meta', `.lock-${accountId}`);
  const runDiskLocked = async (): Promise<T> => await withJsonOwnerFileLock(
    {
      lockPath: lockFile,
      timeoutMs: META_LOCK_TIMEOUT_MS,
      staleAfterMs: META_LOCK_STALE_MS,
      pollIntervalMs: META_LOCK_WAIT_MS,
      errorCode: 'agy_account_meta_lock_timeout',
    },
    async () => {
      const nextHeld = new Set(heldMetaLocks.getStore());
      nextHeld.add(lockFile);
      return await heldMetaLocks.run(nextHeld, work);
    },
  );
  const previous = localMetaLockTurns.get(lockFile) ?? Promise.resolve();
  const next = previous.then(runDiskLocked);
  const settled = next.catch(() => undefined);
  localMetaLockTurns.set(lockFile, settled);
  try {
    return await next;
  } finally {
    if (localMetaLockTurns.get(lockFile) === settled) localMetaLockTurns.delete(lockFile);
  }
}

async function withMetaLockIfUnheld<T>(accountsDir: string, accountId: string, work: () => Promise<T>): Promise<T> {
  const lockFile = join(dirname(accountsDir), '.agy-accounts-meta', `.lock-${accountId}`);
  return heldMetaLocks.getStore()?.has(lockFile) ? await work() : await withAgyLoginMetaLock(accountsDir, accountId, work);
}

export async function deleteAgyLoginMeta(accountsDir: string, accountId: string): Promise<void> {
  await unlink(agyAccountMetaFilePath(accountsDir, accountId)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return;
    throw error;
  });
}

export async function deleteAgyLoginMetaIfCurrent(
  accountsDir: string,
  accountId: string,
  options?: Readonly<{ expectedEntry?: string; pendingDirName?: string; keepLive?: boolean }>,
): Promise<'deleted' | 'mismatch' | 'skipped'> {
  return await withMetaLockIfUnheld(accountsDir, accountId, async () => {
    const meta = await readStoredLoginMeta(accountsDir, accountId);
    if (!meta) return 'deleted';
    if (options?.expectedEntry && meta.loginUid !== options.expectedEntry) return 'mismatch';
    if (options?.pendingDirName) {
      const pendingRaw = await readRawPathEntry(join(accountsDir, options.pendingDirName));
      if (pendingRaw && meta.rawEntries.includes(pendingRaw)) return 'skipped';
    }
    if (options?.keepLive && !options.expectedEntry) {
      const liveRaw = await readRawLoginEntry(accountsDir, accountId);
      if (liveRaw && meta.rawEntries.includes(liveRaw)) return 'skipped';
    }
    await deleteAgyLoginMeta(accountsDir, accountId);
    return 'deleted';
  });
}

/**
 * Purely read-only resolution of an added login's identity and priority (never writes to disk, so concurrent reads across
 * relays or during reauthentication can never race or overwrite staged metadata).
 */
async function resolveAddedLoginIdentity(
  accountsDir: string,
  accountId: string,
  rawEntry: string,
): Promise<ResolvedLoginIdentity> {
  const meta = await readStoredLoginMeta(accountsDir, accountId);
  const dirMarker = rawEntry.startsWith('dir:') ? await readDirMarker(join(accountsDir, accountId)) : null;
  if (!meta) {
    if (dirMarker) return { loginUid: dirMarker, priority: 0, fresh: true, markerBacked: true };
    return { loginUid: `raw:${rawEntry}`, priority: 0, fresh: false, markerBacked: false };
  }
  const matchesRaw = meta.rawEntries.includes(rawEntry);
  const needsStamp = Boolean(meta.stampedEntries?.includes(rawEntry) && rawEntry.startsWith('dir:'));
  const stampMatches = !needsStamp || dirMarker === meta.loginUid;
  if (matchesRaw && stampMatches) {
    const markerBacked = rawEntry.startsWith('dir:') ? dirMarker === meta.loginUid : true;
    return { loginUid: meta.loginUid, priority: meta.priority ?? 0, fresh: meta.fresh === true, markerBacked };
  }
  // Metadata belonged to an earlier login under this name (replaced by hand or by an older CLI on rollback):
  // derive a distinct token even if the OS recycled `rawEntry` so old quota or stale removals cannot match it.
  const replacedDigest = createHash('sha256').update(`${rawEntry}:${meta.loginUid}`).digest('hex').slice(0, 24);
  if (dirMarker) return { loginUid: dirMarker, priority: 0, fresh: true, markerBacked: true };
  return { loginUid: `replaced:${replacedDigest}`, priority: 0, fresh: true, markerBacked: false };
}

/**
 * Writes the per-login metadata sidecar BEFORE `pendingPath` is renamed into `accountsDir/<accountId>` (POSIX `rename`
 * preserves `pendingPath`'s `dev:ino`). During `reauth`, `rawEntries` holds both `currentRaw` and `pendingRaw` until
 * `commit()` runs after `rename`, so concurrent reads before or after `rename` see the same `loginUid` and `priority`.
 */
export async function prepareAgyLoginPlacement(
  accountsDir: string,
  input: Readonly<{ accountId: string; pendingPath: string; mode: 'new' | 'reauth' }>,
): Promise<Readonly<{ loginUid: string; commit: () => Promise<void>; restore: () => Promise<void> }>> {
  return await withMetaLockIfUnheld(accountsDir, input.accountId, async () => {
    const pendingRaw = await readRawPathEntry(input.pendingPath);
    if (!pendingRaw) throw new Error('Pending login directory is missing');
    const previous = await readStoredLoginMeta(accountsDir, input.accountId);
    const currentRaw = input.mode === 'reauth' ? await readRawLoginEntry(accountsDir, input.accountId) : null;
    const currentIdentity = input.mode === 'reauth' && currentRaw
      ? await resolveAddedLoginIdentity(accountsDir, input.accountId, currentRaw)
      : null;
    const loginUid = currentIdentity ? currentIdentity.loginUid : randomUUID();
    const priority = currentIdentity && currentIdentity.priority !== 0 ? currentIdentity.priority : undefined;
    const fresh = currentIdentity ? currentIdentity.fresh : true;
    if (pendingRaw.startsWith('dir:')) await stampDirMarker(input.pendingPath, loginUid);
    const previousStampedCurrent = Boolean(currentRaw && previous?.stampedEntries?.includes(currentRaw));
    const stagedRawEntries = currentRaw && currentRaw !== pendingRaw ? [currentRaw, pendingRaw] : [pendingRaw];
    const stagedStamped = [
      ...(previousStampedCurrent && currentRaw ? [currentRaw] : []),
      ...(pendingRaw.startsWith('dir:') && (!previousStampedCurrent || currentRaw !== pendingRaw) ? [pendingRaw] : []),
    ];
    const staged: StoredLoginMeta = {
      v: 1,
      loginUid,
      rawEntries: stagedRawEntries,
      ...(stagedStamped.length > 0 ? { stampedEntries: stagedStamped } : {}),
      ...(fresh ? { fresh: true } : {}),
      ...(priority !== undefined ? { priority } : {}),
    };
    await writeStoredLoginMeta(accountsDir, input.accountId, staged);
    return {
      loginUid,
      commit: async () => {
        if (stagedRawEntries.length > 1) {
          await withMetaLockIfUnheld(accountsDir, input.accountId, async () => {
            const latest = await readStoredLoginMeta(accountsDir, input.accountId).catch(() => null);
            if (!latest || latest.loginUid !== loginUid) return;
            const { stampedEntries: _s, ...restLatest } = latest;
            await writeStoredLoginMeta(accountsDir, input.accountId, {
              ...restLatest,
              rawEntries: [pendingRaw],
              ...(pendingRaw.startsWith('dir:') ? { stampedEntries: [pendingRaw] } : {}),
            }).catch(() => undefined);
          });
        }
      },
      restore: async () => {
        await withMetaLockIfUnheld(accountsDir, input.accountId, async () => {
          if (previous) await writeStoredLoginMeta(accountsDir, input.accountId, previous).catch(() => undefined);
          else await deleteAgyLoginMeta(accountsDir, input.accountId).catch(() => undefined);
        });
      },
    };
  });
}

/** Unique identity token of an added login (`loginUid` when recorded, or deterministic `raw:<kind>:<dev>:<ino>`); null when absent. */
export async function readAgyLoginEntry(accountsDir: string, accountId: string): Promise<string | null> {
  const rawEntry = await readRawLoginEntry(accountsDir, accountId);
  if (!rawEntry) return null;
  const identity = await resolveAddedLoginIdentity(accountsDir, accountId, rawEntry).catch(
    () => ({ loginUid: `raw:${rawEntry}`, priority: 0, fresh: false, markerBacked: false }),
  );
  return identity.loginUid;
}

export type AgyAccountHome = Readonly<{ accountId: string; homeDir: string; entry?: string }>;

export type AgyAccountUsageOwner = Readonly<{
  /**
   * What a running session showed, filed under the login it names (`accountId`; a CLI that names none ran the
   * default login). A login that is no longer there gets nothing, so a late report cannot bring it back.
   */
  record: (report: AgyAccountUsageReportV1) => Promise<void>;
  /** The added logins' folders on this machine (none off Linux). */
  listHomes: () => Promise<readonly AgyAccountHome[]>;
  /** Every login on this machine, with the limits agy last showed for it. */
  read: () => Promise<readonly AgyAccountUsageV1[]>;
  /** Every login on this machine with its `accountEntry` instance token, for encrypted machine RPC responses. */
  readWithEntries: () => Promise<readonly AgyAccountUsageV1[]>;
  /** Listed logins with instance tokens and whether the stored email is cryptographically bound to that instance (`entryId`). */
  listLoginsForMatch: () => Promise<readonly Readonly<{ accountId: string; email: string | null; accountEntry?: string; entryBound: boolean }>[]>;
  /** The refresh button: starts agy once on this login. True when it reported the limits. */
  refresh: (accountId: string, expectedEntry?: string) => Promise<boolean>;
  /** What agy showed for a login when it was just signed in. */
  recordReading: (accountId: string, reading: AgyAccountUsageReading | null, expectedEntry?: string) => Promise<void>;
  /** Sets a listed login's priority (0 is the default; larger integers are chosen first). False when the login is not listed or was replaced. */
  setPriority: (accountId: string, priority: number, expectedEntry?: string) => Promise<boolean>;
  /** A removed login's reading goes with it, so a later login of that name starts with nothing of it. */
  forget: (accountId: string, options?: string | Readonly<{ expectedEntry?: string; skipMetaDelete?: boolean }>) => Promise<void>;
  /**
   * The real home's login joined the list under this name: its reading becomes that login's. `linkedNow`: the name
   * was free and has just been linked, so a reading still under it is a removed login's leftover.
   */
  takeOverDefault: (accountId: string, how: Readonly<{ linkedNow: boolean }>) => Promise<void>;
  /**
   * Whether a session's login has left this machine's list: an added login whose folder is gone (or replaced by a
   * different entry when `accountEntry` is known), or the real home's own login once the real home joined the list.
   * Only a folder that is surely gone counts, not one that could not be read just now.
   */
  isGone: (accountId: string, accountEntry?: string) => Promise<boolean>;
}>;

/**
 * This machine's agy logins and their last readings, in one local file. Nothing here starts agy on its own.
 * File access runs one request at a time, so two sessions reporting at once cannot overwrite each other.
 */
export function createAgyAccountUsageOwner(params: Readonly<{
  storePath: string;
  defaultHomeDir: string;
  accountsDir: string;
  isAgyInstalled: () => boolean;
  /** Whether the real home has joined the list as one of its logins (agyHomeAdoption.ts): its own login is then not listed. */
  isHomeAdopted: () => Promise<boolean>;
  platform?: NodeJS.Platform;
  probe: (home: AgyAccountHome) => Promise<AgyAccountUsageReading | null>;
  now?: () => number;
}>): AgyAccountUsageOwner {
  const now = params.now ?? Date.now;
  let accounts: readonly StoredAccountUsage[] | null = null;
  let turn: Promise<unknown> = Promise.resolve();
  const refreshing = new Map<string, Promise<boolean>>();

  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const result = turn.then(work);
    turn = result.catch(() => undefined);
    return result;
  };

  const load = async (): Promise<readonly StoredAccountUsage[]> => {
    if (accounts) return accounts;
    // Only "no file yet" and a damaged file start empty. A read that failed for now throws, so the next
    // save cannot drop the other accounts.
    const raw = await readFile(params.storePath, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      logger.infoFile('[agy-accounts] Could not read the saved usage', error.message);
      throw error;
    });
    if (raw === null) {
      accounts = [];
      return accounts;
    }
    let saved: unknown = null;
    try {
      saved = JSON.parse(raw);
    } catch {
      // Reported below, with any other shape it cannot use.
    }
    const parsed = StoredUsageSchema.safeParse(saved);
    if (!parsed.success) logger.infoFile('[agy-accounts] The saved usage is damaged: starting over');
    accounts = parsed.success ? parsed.data.accounts : [];
    return accounts;
  };

  const matchesStoredRow = (saved: StoredAccountUsage | undefined, identity: ResolvedLoginIdentity | undefined): boolean => {
    if (!saved) return false;
    if (!identity) return true;
    if (saved.entryId) return saved.entryId === identity.loginUid;
    return !identity.fresh;
  };

  const store = async (
    accountId: string,
    report: AgyAccountUsageReportV1,
    identity?: ResolvedLoginIdentity,
    options?: Readonly<{ untaggedReport?: boolean }>,
  ): Promise<void> => {
    const current = await load();
    const rawExisting = current.find((account) => account.accountId === accountId);
    const existing = matchesStoredRow(rawExisting, identity) ? rawExisting : undefined;
    if (existing && (existing.observedAtMs ?? 0) > report.observedAtMs) return;
    // Never stamp a replacement's `entryId` onto an email inherited from an untagged legacy row or an untagged older-runner report.
    const inheritsUntaggedEmail = Boolean(
      identity && report.email === null && existing?.email != null && !existing.entryId,
    );
    const bindEntry = Boolean(identity && !options?.untaggedReport && !inheritsUntaggedEmail);
    const next: StoredAccountUsage = {
      accountId,
      ...(bindEntry && identity ? { entryId: identity.loginUid } : {}),
      email: report.email ?? existing?.email ?? null,
      // A plan belongs to its Google account: another account signed in here does not inherit it.
      planTier: report.planTier
        ?? (report.email === null || report.email === existing?.email ? existing?.planTier ?? null : null),
      observedAtMs: report.observedAtMs,
      meters: report.meters,
    };
    accounts = rawExisting ? current.map((account) => (account === rawExisting ? next : account)) : [...current, next];
    await writeJsonAtomic(params.storePath, { v: 1, accounts }).catch((error: unknown) => {
      logger.infoFile('[agy-accounts] Could not save the usage', error instanceof Error ? error.message : String(error));
    });
  };

  type ListedHome = Readonly<{ accountId: string; homeDir: string; rawEntry: string; identity: ResolvedLoginIdentity }>;

  /**
   * Each folder in the accounts directory, or link to one, is a login's home, named by the folder. Linux only:
   * elsewhere agy can keep its sign-in in a keyring that a separate `HOME` does not separate.
   */
  const scanAddedHomes = async (): Promise<ListedHome[]> => {
    if ((params.platform ?? process.platform) !== 'linux') return [];
    const names = await readdir(params.accountsDir).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') logger.infoFile('[agy-accounts] Could not list the logins', error.message);
      return [] as string[];
    });
    const homes = await Promise.all(names
      .filter((name) => AGY_LOGIN_FOLDER_NAME.test(name) && name !== AGY_DEFAULT_ACCOUNT_ID)
      .sort()
      .map(async (name): Promise<ListedHome | null> => {
        const rawEntry = await readRawLoginEntry(params.accountsDir, name);
        if (!rawEntry) return null;
        const homeDir = await realpath(join(params.accountsDir, name)).catch(() => null);
        if (!homeDir) return null;
        const info = await stat(homeDir).catch(() => null);
        if (!info?.isDirectory()) return null;
        const identity = await resolveAddedLoginIdentity(params.accountsDir, name, rawEntry);
        return { accountId: name, homeDir, rawEntry, identity };
      }));
    return homes.filter((home) => home !== null);
  };

  const listAddedHomes = async (): Promise<AgyAccountHome[]> => (await scanAddedHomes()).map((home) => ({
    accountId: home.accountId,
    homeDir: home.homeDir,
    entry: home.identity.loginUid,
  }));

  /** The real home's own login is listed while agy is installed (or it has a reading), until the real home joins the list. */
  const listsDefault = async (saved: boolean): Promise<boolean> => (
    (saved || params.isAgyInstalled()) && !(await params.isHomeAdopted())
  );

  const readAgy = async (accountId: string, expectedEntry?: string): Promise<boolean> => {
    const found = accountId === AGY_DEFAULT_ACCOUNT_ID
      ? (expectedEntry ? null : (await listsDefault(false) ? { accountId, homeDir: params.defaultHomeDir, identity: undefined } : null))
      : await scanAddedHomes().then((homes) => {
        const home = homes.find((candidate) => candidate.accountId === accountId);
        if (!home || (expectedEntry && home.identity.loginUid !== expectedEntry)) return null;
        return { accountId: home.accountId, homeDir: home.homeDir, identity: home.identity };
      });
    if (!found) return false;
    const reading = await params.probe({ accountId: found.accountId, homeDir: found.homeDir });
    if (!reading) return false;
    // agy ran for seconds: a login removed or replaced meanwhile does not get this reading back under its name.
    return await inTurn(async () => {
      let currentIdentity = found.identity;
      if (found.identity !== undefined) {
        const home = (await scanAddedHomes()).find((candidate) => candidate.accountId === accountId);
        if (!home || home.identity.loginUid !== found.identity.loginUid) {
          logger.infoFile('[agy-accounts] A login changed while it was read: its reading is dropped');
          return false;
        }
        currentIdentity = home.identity;
      }
      await store(accountId, { ...reading, meters: [...reading.meters], observedAtMs: now() }, currentIdentity);
      return true;
    });
  };

  const recordReading: AgyAccountUsageOwner['recordReading'] = (accountId, reading, expectedEntry) => inTurn(async () => {
    if (!reading) return;
    let identity: ResolvedLoginIdentity | undefined;
    if (accountId !== AGY_DEFAULT_ACCOUNT_ID) {
      const home = (await scanAddedHomes()).find((candidate) => candidate.accountId === accountId);
      if (!home) return;
      if (expectedEntry && home.identity.loginUid !== expectedEntry) return;
      identity = home.identity;
    }
    await store(accountId, { ...reading, meters: [...reading.meters], observedAtMs: now() }, identity);
  });

  const readAll = async (includeEntries: boolean): Promise<readonly AgyAccountUsageV1[]> => {
    const savedList = await load();
    const saved = new Map(savedList.map((account) => [account.accountId, account]));
    const addedHomes = await scanAddedHomes();
    const out: AgyAccountUsageV1[] = [];
    const homeAdopted = await params.isHomeAdopted();
    if ((saved.has(AGY_DEFAULT_ACCOUNT_ID) || params.isAgyInstalled()) && !homeAdopted) {
      const defaultMeta = await readStoredLoginMeta(params.accountsDir, AGY_DEFAULT_ACCOUNT_ID);
      const defaultPriority = defaultMeta && defaultMeta.rawEntries.length === 0 ? (defaultMeta.priority ?? 0) : 0;
      const base = saved.get(AGY_DEFAULT_ACCOUNT_ID)
        ?? { accountId: AGY_DEFAULT_ACCOUNT_ID, email: null, planTier: null, observedAtMs: null, meters: [] };
      const { entryId: _e, priority: _p, accountEntry: _a, ...clean } = base;
      out.push(defaultPriority !== 0 ? { ...clean, priority: defaultPriority } : clean);
    }
    const adoptedDefaultRow = homeAdopted ? saved.get(AGY_DEFAULT_ACCOUNT_ID) : undefined;
    const realDefaultHome = adoptedDefaultRow ? await realpath(params.defaultHomeDir).catch(() => null) : null;
    for (const home of addedHomes) {
      const candidate = saved.get(home.accountId);
      const inheritedDefault = !matchesStoredRow(candidate, home.identity) && adoptedDefaultRow && realDefaultHome === home.homeDir
        ? { ...adoptedDefaultRow, accountId: home.accountId }
        : undefined;
      const base = matchesStoredRow(candidate, home.identity) && candidate
        ? candidate
        : (inheritedDefault ?? { accountId: home.accountId, email: null, planTier: null, observedAtMs: null, meters: [] });
      const { entryId: _e, priority: _p, accountEntry: _a, ...clean } = base;
      const { priority } = home.identity;
      out.push({
        ...clean,
        ...(includeEntries ? { accountEntry: home.identity.loginUid } : {}),
        ...(priority !== 0 ? { priority } : {}),
      });
    }
    return out;
  };

  return {
    record: (report) => inTurn(async () => {
      const accountId = report.accountId ?? AGY_DEFAULT_ACCOUNT_ID;
      let identity: ResolvedLoginIdentity | undefined;
      if (accountId === AGY_DEFAULT_ACCOUNT_ID) {
        if (await params.isHomeAdopted()) return;
      } else {
        const home = (await scanAddedHomes()).find((candidate) => candidate.accountId === accountId);
        if (!home) return;
        if (report.accountEntry) {
          if (home.identity.loginUid !== report.accountEntry) return;
        } else if (home.identity.fresh) {
          // A runner started before entry tagging never ran on a newly placed/replaced login.
          return;
        }
        identity = home.identity;
      }
      await store(accountId, report, identity, { untaggedReport: accountId !== AGY_DEFAULT_ACCOUNT_ID && !report.accountEntry });
    }),
    listHomes: listAddedHomes,
    read: () => inTurn(() => readAll(false)),
    readWithEntries: () => inTurn(() => readAll(true)),
    listLoginsForMatch: () => inTurn(async () => {
      const savedList = await load();
      const saved = new Map(savedList.map((account) => [account.accountId, account]));
      const addedHomes = await scanAddedHomes();
      const homeAdopted = await params.isHomeAdopted();
      const out: Array<Readonly<{ accountId: string; email: string | null; accountEntry?: string; entryBound: boolean }>> = [];
      if ((saved.has(AGY_DEFAULT_ACCOUNT_ID) || params.isAgyInstalled()) && !homeAdopted) {
        out.push({
          accountId: AGY_DEFAULT_ACCOUNT_ID,
          email: saved.get(AGY_DEFAULT_ACCOUNT_ID)?.email ?? null,
          entryBound: true,
        });
      }
      const adoptedDefaultRow = homeAdopted ? saved.get(AGY_DEFAULT_ACCOUNT_ID) : undefined;
      const realDefaultHome = adoptedDefaultRow ? await realpath(params.defaultHomeDir).catch(() => null) : null;
      for (const home of addedHomes) {
        const candidate = saved.get(home.accountId);
        // Only a marker-backed non-fallback identity (`.piggercode-uid` or symlink, not `raw:` / `replaced:` dev:ino fallback)
        // proves the folder was not recreated on a reused inode by an older CLI.
        const exactMatch = Boolean(
          home.identity.markerBacked
          && candidate?.entryId
          && candidate.entryId === home.identity.loginUid
          && !home.identity.loginUid.startsWith('raw:')
          && !home.identity.loginUid.startsWith('replaced:'),
        );
        const inheritedDefault = !matchesStoredRow(candidate, home.identity) && adoptedDefaultRow && realDefaultHome === home.homeDir
          ? adoptedDefaultRow
          : undefined;
        const email = matchesStoredRow(candidate, home.identity) && candidate
          ? candidate.email
          : (inheritedDefault?.email ?? null);
        out.push({
          accountId: home.accountId,
          email,
          accountEntry: home.identity.loginUid,
          entryBound: exactMatch || Boolean(inheritedDefault),
        });
      }
      return out;
    }),
    recordReading,
    setPriority: (accountId, priority, expectedEntry) => inTurn(async () => {
      if (!AGY_LOGIN_FOLDER_NAME.test(accountId) && accountId !== AGY_DEFAULT_ACCOUNT_ID) return false;
      const current = await load();
      const normalized = Math.trunc(priority) || 0;
      if (accountId === AGY_DEFAULT_ACCOUNT_ID) {
        if (!(await listsDefault(current.some((account) => account.accountId === AGY_DEFAULT_ACCOUNT_ID)))) return false;
        if (expectedEntry) return false;
        return await withAgyLoginMetaLock(params.accountsDir, AGY_DEFAULT_ACCOUNT_ID, async () => {
          if (normalized === 0) {
            await deleteAgyLoginMeta(params.accountsDir, AGY_DEFAULT_ACCOUNT_ID);
            return true;
          }
          await writeStoredLoginMeta(params.accountsDir, AGY_DEFAULT_ACCOUNT_ID, {
            v: 1,
            loginUid: AGY_DEFAULT_ACCOUNT_ID,
            rawEntries: [],
            priority: normalized,
          });
          return true;
        });
      }
      return await withAgyLoginMetaLock(params.accountsDir, accountId, async () => {
        const home = (await scanAddedHomes()).find((candidate) => candidate.accountId === accountId);
        if (!home) return false;
        if (expectedEntry && home.identity.loginUid !== expectedEntry) return false;
        const existingMeta = await readStoredLoginMeta(params.accountsDir, accountId);
        const isDir = home.rawEntry.startsWith('dir:');
        if (isDir) await stampDirMarker(join(params.accountsDir, accountId), home.identity.loginUid);
        const rawEntries = existingMeta && existingMeta.loginUid === home.identity.loginUid && existingMeta.rawEntries.includes(home.rawEntry)
          ? existingMeta.rawEntries
          : [home.rawEntry];
        const stampedEntries = isDir
          ? [...new Set([...(existingMeta?.loginUid === home.identity.loginUid ? (existingMeta.stampedEntries ?? []) : []), home.rawEntry])]
          : undefined;
        await writeStoredLoginMeta(params.accountsDir, accountId, {
          v: 1,
          loginUid: home.identity.loginUid,
          rawEntries,
          ...(stampedEntries && stampedEntries.length > 0 ? { stampedEntries } : {}),
          ...(home.identity.fresh ? { fresh: true } : {}),
          ...(normalized !== 0 ? { priority: normalized } : {}),
        });
        return true;
      });
    }),
    forget: (accountId, options) => inTurn(async () => {
      const expectedEntry = typeof options === 'string' ? options : options?.expectedEntry;
      const skipMetaDelete = typeof options === 'object' && options?.skipMetaDelete === true;
      if (!skipMetaDelete && (AGY_LOGIN_FOLDER_NAME.test(accountId) || accountId === AGY_DEFAULT_ACCOUNT_ID)) {
        const outcome = await deleteAgyLoginMetaIfCurrent(params.accountsDir, accountId, {
          ...(expectedEntry ? { expectedEntry } : {}),
          pendingDirName: `.adding-${accountId}`,
          keepLive: true,
        }).catch((error: unknown) => {
          logger.infoFile('[agy-accounts] Could not remove a login\'s metadata', error instanceof Error ? error.message : String(error));
          return 'deleted' as const;
        });
        if (outcome === 'mismatch') return;
      }
      const current = await load();
      const hasRow = current.some((account) => account.accountId === accountId
        && (!expectedEntry || !account.entryId || account.entryId === expectedEntry));
      if (hasRow) {
        accounts = current.filter((account) => !(account.accountId === accountId
          && (!expectedEntry || !account.entryId || account.entryId === expectedEntry)));
        await writeJsonAtomic(params.storePath, { v: 1, accounts }).catch((error: unknown) => {
          logger.infoFile('[agy-accounts] Could not save the usage', error instanceof Error ? error.message : String(error));
        });
      }
    }),
    takeOverDefault: (accountId, how) => inTurn(async () => {
      const current = await load();
      const reading = current.find((account) => account.accountId === AGY_DEFAULT_ACCOUNT_ID);
      const targetUid = await withAgyLoginMetaLock(params.accountsDir, accountId, async () => {
        const rawEntry = await readRawLoginEntry(params.accountsDir, accountId);
        const defaultMeta = await readStoredLoginMeta(params.accountsDir, AGY_DEFAULT_ACCOUNT_ID);
        const defaultPriority = defaultMeta && defaultMeta.rawEntries.length === 0 ? (defaultMeta.priority ?? 0) : 0;
        let resolvedUid: string | undefined;
        if (rawEntry) {
          const restartIdentity = !how.linkedNow ? await resolveAddedLoginIdentity(params.accountsDir, accountId, rawEntry) : null;
          const priority = defaultPriority !== 0 ? defaultPriority : (restartIdentity && restartIdentity.priority !== 0 ? restartIdentity.priority : undefined);
          const loginUid = how.linkedNow ? randomUUID() : restartIdentity!.loginUid;
          const isDir = rawEntry.startsWith('dir:');
          if (isDir) await stampDirMarker(join(params.accountsDir, accountId), loginUid);
          const nextMeta: StoredLoginMeta = {
            v: 1,
            loginUid,
            rawEntries: [rawEntry],
            ...(isDir ? { stampedEntries: [rawEntry] } : {}),
            ...(how.linkedNow ? { fresh: true } : (restartIdentity?.fresh ? { fresh: true } : {})),
            ...(priority !== undefined ? { priority } : {}),
          };
          await writeStoredLoginMeta(params.accountsDir, accountId, nextMeta);
          resolvedUid = nextMeta.loginUid;
        } else if (how.linkedNow) {
          await deleteAgyLoginMeta(params.accountsDir, accountId);
        }
        await deleteAgyLoginMeta(params.accountsDir, AGY_DEFAULT_ACCOUNT_ID);
        return resolvedUid;
      });
      // A join finished after a restart, with the reading already handed over: what the name has is its own.
      if (!reading && !how.linkedNow) return;
      // The same files under another name: what agy last showed for them, as and when it showed it. A reading left
      // under that name by a login removed without its reading (by hand) is not this login's.
      const rest = current.filter((account) => account.accountId !== accountId);
      if (!reading && rest.length === current.length) return;
      const nextAccounts = reading
        ? rest.map((account) => (
          account === reading
            ? { ...reading, accountId, ...(targetUid ? { entryId: targetUid } : {}) }
            : account
        ))
        : rest;
      await writeJsonAtomic(params.storePath, { v: 1, accounts: nextAccounts });
      accounts = nextAccounts;
    }),
    isGone: async (accountId, accountEntry) => {
      if (accountId === AGY_DEFAULT_ACCOUNT_ID) return await params.isHomeAdopted();
      if (!AGY_LOGIN_FOLDER_NAME.test(accountId)) return true;
      if (accountEntry) {
        const currentEntry = await readAgyLoginEntry(params.accountsDir, accountId);
        if (currentEntry === null || currentEntry !== accountEntry) return true;
      }
      // Followed through a link, as the list does: a link whose folder is gone is not listed either.
      return await stat(join(params.accountsDir, accountId)).then(
        () => false,
        (error: NodeJS.ErrnoException) => error.code === 'ENOENT',
      );
    },
    refresh: (accountId, expectedEntry) => {
      // Two screens pressing at once start agy once. The probe has a deadline, so this always settles.
      const running = !expectedEntry ? refreshing.get(accountId) : undefined;
      if (running) return running;
      const started = readAgy(accountId, expectedEntry)
        .catch((error: unknown) => {
          logger.infoFile('[agy-accounts] Reading a login failed', error instanceof Error ? error.message : String(error));
          return false;
        })
        .finally(() => {
          if (refreshing.get(accountId) === started) refreshing.delete(accountId);
        });
      if (!expectedEntry) refreshing.set(accountId, started);
      return started;
    },
  };
}
