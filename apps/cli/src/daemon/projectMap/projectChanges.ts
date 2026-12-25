import {
  PROJECT_MAP_FOLDER,
  SCM_OPERATION_ERROR_CODES,
  type ScmFileChange,
  type ScmLogListRequest,
  type ScmLogListResponse,
} from '@piggercode/protocol';

import { logger } from '@/ui/logger';

import { listProjectFiles, type ListedFolder } from './projectFiles';
import type { ProjectMapBase } from './projectMapBase';
import { ProjectMapGenerationError, untilStopped } from './projectMapGenerationError';

/** What has changed in a project since its map was last right. Paths are relative to its folder, and mostly of files. */
export type ProjectChanges = Readonly<{
  added: readonly string[];
  deleted: readonly string[];
  /** Files that were and are there, with other content in the commits. Without Git there are none to see. */
  modified: readonly string[];
  /** The titles of the commits in between, the newest first. */
  commits: readonly string[];
}>;

/** The machine's own `scm.log.list`: it asks the computer that shares a folder instead of reading over the network. */
export type ReadProjectLog = (request: Pick<ScmLogListRequest, 'cwd' | 'since' | 'limit'>) => Promise<ScmLogListResponse>;

/** For the question only, which tells of the newest; what is compared are the two states, whatever lies between them. */
const MAX_COMMITS = 100;

const isOfTheMap = (path: string): boolean => path === PROJECT_MAP_FOLDER || path.startsWith(`${PROJECT_MAP_FOLDER}/`);

const pathsOf = (changes: readonly ScmFileChange[], kind: ScmFileChange['kind']): string[] => (
  changes.filter((change) => change.kind === kind).map(({ path }) => path)
);

/**
 * Git tells what differs between two commits, and between the last one and the files. From both, and from what was not
 * committed the time before, follows what was there then and what is there now. What is changed and not committed yet
 * is no change: it will be one when it is committed.
 */
function changesOfGit(
  then: NonNullable<ProjectMapBase['git']>,
  committed: readonly ScmFileChange[],
  uncommitted: readonly ScmFileChange[],
): Pick<ProjectChanges, 'added' | 'deleted' | 'modified'> {
  const inCommits = new Map(committed.map(({ path, kind }) => [path, kind]));
  const inFiles = new Map(uncommitted.map(({ path, kind }) => [path, kind]));
  const addedThen = new Set(then.added);
  const deletedThen = new Set(then.deleted);
  const changes = { added: [] as string[], deleted: [] as string[], modified: [] as string[] };
  for (const path of new Set([...inCommits.keys(), ...inFiles.keys(), ...addedThen, ...deletedThen])) {
    const between = inCommits.get(path);
    const since = inFiles.get(path);
    const commitHad = between ? between !== 'added' : since ? since !== 'added' : deletedThen.has(path);
    const commitHas = between ? between !== 'deleted' : commitHad;
    const was = addedThen.has(path) || (commitHad && !deletedThen.has(path));
    const is = since === 'added' || (commitHas && since !== 'deleted');
    if (is && !was) changes.added.push(path);
    else if (was && !is) changes.deleted.push(path);
    else if (was && is && between === 'modified') changes.modified.push(path);
  }
  return changes;
}

type Names = ReadonlyMap<string, ReadonlySet<string>>;

const asNames = (folders: readonly ListedFolder[]): Names => new Map(folders.map(({ path, names }) => [path, new Set(names)]));

/** Everything listed that is not a folder listed itself: files, and folders that were not opened. */
function* leavesOf(names: Names): Generator<string> {
  for (const [folder, inside] of names) {
    for (const name of inside) {
      const path = `${folder && `${folder}/`}${name.replace(/\/$/, '')}`;
      if (!name.endsWith('/') || !names.has(path)) yield path;
    }
  }
}

/** Whether the names show that nothing is at the path. A folder that is not listed whole shows nothing. */
function lacks(names: Names, path: string): boolean {
  const parts = path.split('/');
  for (let at = 0; at < parts.length; at += 1) {
    const inside = names.get(parts.slice(0, at).join('/'));
    if (!inside) return false;
    if (!inside.has(parts[at]!) && !inside.has(`${parts[at]}/`)) return true;
  }
  return false;
}

function changesOfNames(then: readonly ListedFolder[], now: readonly ListedFolder[]): Pick<ProjectChanges, 'added' | 'deleted' | 'modified'> {
  const before = asNames(then);
  const after = asNames(now);
  return {
    added: [...leavesOf(after)].filter((path) => lacks(before, path)),
    deleted: [...leavesOf(before)].filter((path) => lacks(after, path)),
    modified: [],
  };
}

function withoutTheMap(changes: Pick<ProjectChanges, 'added' | 'deleted' | 'modified'>, commits: readonly string[]): ProjectChanges {
  const own = (paths: readonly string[]): string[] => paths.filter((path) => !isOfTheMap(path));
  return { added: own(changes.added), deleted: own(changes.deleted), modified: own(changes.modified), commits };
}

/**
 * What has changed since `base`, and how the project stands now, for the next time. Changes are null when there is
 * nothing to compare with: the first time, and when the repository no longer has the commit it stood on. Takes no AI.
 */
export async function compareProject(params: Readonly<{
  folder: string;
  base: ProjectMapBase;
  readLog: ReadProjectLog;
  signal: AbortSignal;
  /** The names in the project, for one Git does not know. */
  listNames?: () => Promise<readonly ListedFolder[]>;
}>): Promise<Readonly<{ changes: ProjectChanges | null; now: ProjectMapBase }>> {
  const { folder, base, signal } = params;
  const log = await untilStopped(signal, params.readLog({ cwd: folder, since: base.git ? base.git.head : 'HEAD', limit: MAX_COMMITS }));
  if (!log.success && log.errorCode !== SCM_OPERATION_ERROR_CODES.NOT_REPOSITORY) {
    logger.infoFile('[project-map] The source control gave no answer', { errorCode: log.errorCode });
    throw new ProjectMapGenerationError('changes_unreadable');
  }
  if (log.success && log.changes) {
    const { head, committed, uncommitted } = log.changes;
    const now = { ...base, git: { head, added: pathsOf(uncommitted, 'added'), deleted: pathsOf(uncommitted, 'deleted') } };
    if (!base.git || !committed) return { changes: null, now };
    const commits = (log.entries ?? []).map((entry) => entry.subject);
    return { changes: withoutTheMap(changesOfGit(base.git, committed, uncommitted), commits), now };
  }
  // No repository, other source control than Git, too much to list, or a computer that cannot tell yet.
  if (log.success) logger.infoFile('[project-map] Compared by its names: the source control has not said what changed');
  const names = await (params.listNames ?? (async () => (await listProjectFiles(folder, signal)).whole))();
  return { changes: base.names ? withoutTheMap(changesOfNames(base.names, names), []) : null, now: { ...base, names: names.map((one) => ({ path: one.path, names: [...one.names] })) } };
}
