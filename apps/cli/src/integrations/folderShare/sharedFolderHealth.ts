import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';

import type { FailureReason } from '@piggercode/protocol';

import { listAcceptedComputers } from './acceptedComputers';
import {
  isWithin,
  listSharedFolderMounts,
  readMountinfoIfAny,
  realHomeOf,
  startMountProbe,
  type MountProbe,
  type SharedFolderMount,
} from './sharedFolderMounts';

/** How long one answer of a shared folder stands before the folder is asked again. */
const SHARED_FOLDER_ANSWER_FRESH_MS = 10_000;

/** Why a shared folder cannot be used now: in English, and as the reason the app says in its own language. */
export type SharedFolderProblem = Readonly<{ problem: string; failureReason: FailureReason }>;

export type SharedFolderPathCheck =
  | Readonly<{ inSharedFolder: boolean; problem: null }>
  | (Readonly<{ inSharedFolder: true }> & SharedFolderProblem);

/**
 * Where a path in a shared folder is: in a mounted folder (`path` as the home names it, and the machine of the
 * computer that shares it, null when this server has no key of that computer), or at a place nothing is mounted at.
 */
export type SharedFolderLocation =
  | Readonly<{ kind: 'mounted'; mount: SharedFolderMount; path: string; machineId: string | null }>
  | (Readonly<{ kind: 'notConnected' }> & SharedFolderProblem);

/**
 * The shared folders at one moment: the mount table, and authorized_keys once something needs it, are read a single
 * time for all the paths of one request (a folder's entries, a project's possible icons). The next request reads again.
 */
export type SharedFolders = Readonly<{
  /**
   * Whether `path` lies in a shared folder, mounted or not. Nothing touches the folder: the path is taken as written
   * (`..` and `.` resolved, no links followed, which would touch the folder).
   */
  covers: (path: string) => boolean;
  /** Where `path` is when it lies in a shared folder, null elsewhere; the path taken as written, as `covers` does. */
  locate: (path: string) => SharedFolderLocation | null;
  /** Whether `path` can be used now (`createSharedFolderHealth`). */
  check: (path: string) => Promise<SharedFolderPathCheck>;
}>;

/**
 * This home's authorized_keys, where the server records the places computers may mount their folders at
 * (`acceptedComputers.ts`); none where there is no such file to read.
 */
function readAuthorizedKeysIfAny(homeDir: string): string {
  try {
    return readFileSync(join(homeDir, '.ssh', 'authorized_keys'), 'utf8');
  } catch {
    return '';
  }
}

/**
 * Checks a path before this process starts anything there or touches it. A folder another computer shares
 * here answers only while that computer's connection is up; anything started in it while the connection
 * hangs (a process's working directory, a stat, a realpath) waits until the connection is ended, and in a
 * daemon that holds every other request too. So a path in a shared folder is used only while the folder
 * answers. A path elsewhere costs one read of the mount table and of authorized_keys. One probe at a time
 * per folder: an answer stands for 10 s, a missing one only until its probe is gone, and while a probe is held by
 * a dead connection no other is started.
 *
 * A place a computer may mount a folder at (its authorized_keys line) counts as that folder while nothing is
 * mounted there: the computer is not connected. Using it then would put a session in an empty folder of this
 * server instead of the computer's, and whatever it made there would keep the folder from mounting again
 * (`serve` mounts only over an empty place).
 */
export function createSharedFolderHealth(deps: Readonly<{
  homeDir?: () => string;
  readMountinfo?: () => string;
  readAuthorizedKeys?: (homeDir: string) => string;
  probe?: (path: string) => MountProbe;
  now?: () => number;
}> = {}) {
  const homeDirOf = deps.homeDir ?? homedir;
  const readTable = deps.readMountinfo ?? readMountinfoIfAny;
  const readKeys = deps.readAuthorizedKeys ?? readAuthorizedKeysIfAny;
  const probe = deps.probe ?? startMountProbe;
  const now = deps.now ?? Date.now;
  const asked = new Map<string, { at: number; answers: Promise<boolean>; probeRunning: boolean; answered: boolean | null }>();

  const shown = (homeDir: string, folder: string) => isWithin(folder, homeDir) ? `~/${relative(homeDir, folder)}` : folder;

  const unavailable = (path: string, computer: string, how: string): SharedFolderProblem => ({
    problem: `${path} is a folder the computer ${computer} shares here, and that computer is ${how}. Try again once it is back.`,
    failureReason: { code: 'shared_folder_unavailable', params: { path, computer } },
  });

  const notConnected = (homeDir: string, place: Readonly<{ label: string; path: string }>) =>
    unavailable(shown(homeDir, place.path), place.label, 'not connected now (asleep or offline), so the folder is not here');

  const read = (): SharedFolders => {
    const homeDir = homeDirOf();
    const realHome = realHomeOf(homeDir);
    // Innermost first.
    const mounts = listSharedFolderMounts(homeDir, readTable()).sort((left, right) => right.path.length - left.path.length);
    let accepted: ReturnType<typeof listAcceptedComputers> | null = null;
    const computers = () => (accepted ??= listAcceptedComputers(readKeys(homeDir)));

    /**
     * `path` as the home names it: a home reached through a symbolic link (/home/u → /srv/homes/u) has its shared
     * folders listed under the home as named, so a path spelled through the real home is read as that one.
     */
    const asNamedUnderHome = (path: string) =>
      realHome !== homeDir && isWithin(path, realHome) ? join(homeDir, relative(realHome, path)) : path;

    /** The mounted shared folder that holds `path` (the innermost), if any. */
    const mountOf = (path: string) => mounts.find((candidate) => isWithin(path, candidate.path));

    /** The place a computer may mount a folder at that holds `path`, as the home names it, if any. */
    const placeOf = (path: string) => {
      for (const computer of computers()) {
        for (const place of computer.places) {
          const placePath = join(homeDir, place);
          if (isWithin(path, placePath)) return { label: computer.label, path: placePath };
        }
      }
      return null;
    };

    return {
      covers(path) {
        const normalized = asNamedUnderHome(resolve(path));
        return mountOf(normalized) !== undefined || placeOf(normalized) !== null;
      },
      locate(path) {
        const normalized = asNamedUnderHome(resolve(path));
        const mount = mountOf(normalized);
        if (mount) {
          const computer = computers().find((candidate) => candidate.label === mount.label);
          return { kind: 'mounted', mount, path: normalized, machineId: computer?.machineId ?? null };
        }
        const place = placeOf(normalized);
        return place ? { kind: 'notConnected', ...notConnected(homeDir, place) } : null;
      },
      async check(path) {
        const normalized = asNamedUnderHome(resolve(path));
        const mount = mountOf(normalized);
        if (!mount) {
          const place = placeOf(normalized);
          if (!place) return { inSharedFolder: false, problem: null };
          return { inSharedFolder: true, ...notConnected(homeDir, place) };
        }
        const key = `${mount.device} ${mount.path}`;
        let entry = asked.get(key);
        // A folder that did not answer is asked again as soon as its probe is gone: a persistent mount keeps its
        // device when the computer connects again, so the device alone does not show that it came back.
        if (!entry || (!entry.probeRunning && (entry.answered === false || now() - entry.at > SHARED_FOLDER_ANSWER_FRESH_MS))) {
          const started = probe(mount.path);
          const fresh = { at: now(), answers: started.answers, probeRunning: true, answered: null as boolean | null };
          void started.answers.then((answered) => {
            fresh.answered = answered;
          });
          void started.exited.then(() => {
            fresh.probeRunning = false;
          });
          asked.set(key, fresh);
          entry = fresh;
        }
        if (await entry.answers) return { inSharedFolder: true, problem: null };
        return { inSharedFolder: true, ...unavailable(shown(homeDir, mount.path), mount.label, 'not answering now (asleep or offline)') };
      },
    };
  };

  return {
    read,
    covers: (path: string): boolean => read().covers(path),
    locate: (path: string): SharedFolderLocation | null => read().locate(path),
    check: (path: string): Promise<SharedFolderPathCheck> => read().check(path),
  };
}

const sharedFolderHealth = createSharedFolderHealth();

/**
 * `createSharedFolderHealth()` for this process. Callers ask `isInSharedFolder` first and await
 * `checkSharedFolderPath` only for a path in a shared folder, so everything else starts as before.
 */
export const isInSharedFolder = (path: string): boolean => sharedFolderHealth.covers(path);
export const readSharedFolders = (): SharedFolders => sharedFolderHealth.read();
export const checkSharedFolderPath = (path: string): Promise<SharedFolderPathCheck> => sharedFolderHealth.check(path);
export const locateSharedFolderPath = (path: string): SharedFolderLocation | null => sharedFolderHealth.locate(path);
