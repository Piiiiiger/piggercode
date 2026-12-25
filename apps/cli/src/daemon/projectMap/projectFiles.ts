import { lstat, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { checkSharedFolderPath, locateSharedFolderPath } from '@/integrations/folderShare/sharedFolderHealth';

import { ProjectMapGenerationError, untilStopped } from './projectMapGenerationError';

/** Named in the list but never opened, like folders whose name starts with a dot: others' code, and what a build makes anew. */
const NOT_OPENED = new Set([
  'node_modules', 'bower_components', 'vendor', 'Pods', 'venv', '__pycache__',
  'dist', 'build', 'out', 'target', 'coverage', 'DerivedData',
]);

/** The list goes into the prompt, so it has a bound: an AI looks further by itself, or is told what it was not shown. */
const MAX_FOLDERS = 100;
const MAX_NAMES_PER_FOLDER = 40;

/** What these reads need of the machine; tests stand in for a computer that does not answer. */
export type ProjectFolderAccess = Readonly<{
  check: typeof checkSharedFolderPath;
  locate: typeof locateSharedFolderPath;
  readdir: (path: string) => Promise<ReadonlyArray<Readonly<{ name: string; isDirectory: () => boolean }>>>;
}>;

const machine: ProjectFolderAccess = {
  check: checkSharedFolderPath,
  locate: locateSharedFolderPath,
  readdir: async (path) => await readdir(path, { withFileTypes: true }),
};

/** The last read under way in each folder another computer shares here. */
const lastReads = new Map<string, Promise<unknown>>();

/**
 * Reads something of a project. A read in a folder another computer shares holds one of this process's few file
 * threads until that computer answers or its connection ends, so there is one at a time in each such folder, whoever
 * asks, and none in a folder that does not answer.
 */
async function read<T>(path: string, signal: AbortSignal, how: (path: string) => Promise<T>, access: ProjectFolderAccess): Promise<T> {
  const ask = async (): Promise<T> => {
    signal.throwIfAborted();
    if ((await access.check(path)).problem) throw new ProjectMapGenerationError('folder_unavailable');
    signal.throwIfAborted();
    return await how(path);
  };
  const shared = access.locate(path);
  if (shared?.kind !== 'mounted') return await untilStopped(signal, ask());
  const mine = (lastReads.get(shared.mount.path) ?? Promise.resolve()).then(ask);
  lastReads.set(shared.mount.path, mine.catch(() => undefined));
  return await untilStopped(signal, mine);
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/** What is at `path`, itself and not what a link leads to; null when there is nothing. */
export async function whatIsAt(path: string, signal: AbortSignal): Promise<Awaited<ReturnType<typeof lstat>> | null> {
  try {
    return await read(path, signal, lstat, machine);
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

/** Whether the project has something at `path`, given relative to its folder. */
export async function projectHas(folder: string, path: string, signal: AbortSignal): Promise<boolean> {
  try {
    await read(join(folder, path), signal, stat, machine);
    return true;
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ProjectMapGenerationError) throw error;
    return false;
  }
}

/** A folder of the project, '' for the project's own, with all the names in it; those of folders end with a `/`. */
export type ListedFolder = Readonly<{ path: string; names: readonly string[] }>;

export type ProjectFiles = Readonly<{
  /** The folders with what is in them, one line each, level by level: an AI that only reads files has no other way to know which there are. */
  list: string;
  /** False when some folder or name is missing from the list. */
  complete: boolean;
  /** The folders the list has whole. */
  whole: readonly ListedFolder[];
}>;

/** Lists what is in the project, level by level. */
export async function listProjectFiles(
  folder: string,
  signal: AbortSignal,
  /** Told of each folder inside the project before it is read. */
  onFolder: (path: string) => void = () => {},
  access: ProjectFolderAccess = machine,
): Promise<ProjectFiles> {
  const lines: string[] = [];
  const whole: ListedFolder[] = [];
  let complete = true;
  const folders = [''];
  for (const inside of folders) { // grows while it is gone through
    if (lines.length === MAX_FOLDERS) {
      complete = false;
      break;
    }
    if (inside) onFolder(inside);
    let entries: Awaited<ReturnType<ProjectFolderAccess['readdir']>>;
    try {
      entries = await read(join(folder, inside), signal, access.readdir, access);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof ProjectMapGenerationError) throw error;
      if (inside === '') throw new ProjectMapGenerationError(isMissing(error) ? 'folder_gone' : 'folder_unavailable');
      complete = false;
      continue;
    }
    const names = entries
      .filter((entry) => entry.name !== '.git')
      .map((entry) => ({ name: entry.name, isFolder: entry.isDirectory() }))
      .sort((a, b) => Number(b.isFolder) - Number(a.isFolder) || (a.name < b.name ? -1 : 1));
    const shown = names.slice(0, MAX_NAMES_PER_FOLDER);
    const written = shown.map(({ name, isFolder }) => (isFolder ? `${name}/` : name));
    if (shown.length < names.length) complete = false;
    else whole.push({ path: inside, names: written });
    const more = shown.length < names.length ? `, and ${names.length - shown.length} more` : '';
    lines.push(`${inside || '.'}: ${written.join(', ')}${more}`);
    for (const { name, isFolder } of shown) {
      if (isFolder && !name.startsWith('.') && !NOT_OPENED.has(name)) folders.push(inside ? `${inside}/${name}` : name);
    }
  }
  return { list: lines.join('\n'), complete, whole };
}
