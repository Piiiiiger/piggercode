import { randomUUID } from 'node:crypto';
import { appendFile, link, mkdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { projectMapFilePath, projectMapIgnoreFilePath, projectMapIgnoreLinesToAdd } from '@piggercode/protocol';

import { whatIsAt } from './projectFiles';
import { ProjectMapGenerationError } from './projectMapGenerationError';

function codeOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

/**
 * Whether a new map can go where the project's map belongs. A map that is there stays, and a link in its place, which
 * a repository can bring along, is not followed: what is written for one project never lands in another.
 */
export async function checkPlaceForNewMap(folder: string, signal: AbortSignal): Promise<void> {
  const path = projectMapFilePath(folder);
  for (const place of [dirname(path), projectMapIgnoreFilePath(folder)]) {
    if ((await whatIsAt(place, signal))?.isSymbolicLink()) throw new ProjectMapGenerationError('map_elsewhere');
  }
  if (await whatIsAt(path, signal)) throw new ProjectMapGenerationError('map_exists');
}

/** Adds the lines that keep the map, and the ignore file itself, out of the project's Git. The user's own stay as they are. */
async function keepOutOfGit(folder: string): Promise<void> {
  const path = projectMapIgnoreFilePath(folder);
  const existing = await readFile(path, 'utf8').catch((error: unknown) => {
    if (codeOf(error) === 'ENOENT') return null;
    throw error;
  });
  const missing = projectMapIgnoreLinesToAdd(existing);
  if (missing) await appendFile(path, missing);
}

/** Puts the finished file in its place, which fails when something is there: nothing here replaces or removes a map. */
async function putInPlace(finished: string, path: string, text: string): Promise<void> {
  try {
    await link(finished, path);
    return;
  } catch (error) {
    if (codeOf(error) === 'EEXIST') throw new ProjectMapGenerationError('map_exists');
  }
  // Nothing can have two names here (exFAT, some network drives), so it is written once more, still only as a new file.
  try {
    await writeFile(path, text, { flag: 'wx' });
  } catch (error) {
    throw new ProjectMapGenerationError(codeOf(error) === 'EEXIST' ? 'map_exists' : 'write_failed', { cause: error });
  }
  if (await readFile(path, 'utf8') !== text) throw new ProjectMapGenerationError('write_failed');
}

/**
 * Writes the project's first map: whole or not at all, since a shared folder can keep only the beginning of a file.
 * From `onLastStep` on it is too late to stop: putting the finished file in place goes through to the end.
 */
export async function writeNewProjectMap(folder: string, text: string, signal: AbortSignal, onLastStep: () => void): Promise<void> {
  const path = projectMapFilePath(folder);
  const own = join(dirname(path), `.project-map-${randomUUID()}.tmp`);
  let isFolderNew = false;
  try {
    await checkPlaceForNewMap(folder, signal);
    await mkdir(dirname(path)).then(() => { isFolderNew = true; }, (error: unknown) => {
      if (codeOf(error) === 'ENOENT') throw new ProjectMapGenerationError('folder_gone');
      if (codeOf(error) !== 'EEXIST') throw error;
    });
    await writeFile(own, text, { flag: 'wx' });
    if (await readFile(own, 'utf8') !== text) throw new ProjectMapGenerationError('write_failed');
    signal.throwIfAborted();
    onLastStep();
    await keepOutOfGit(folder);
    await putInPlace(own, path, text);
  } catch (error) {
    signal.throwIfAborted();
    throw error instanceof ProjectMapGenerationError ? error : new ProjectMapGenerationError('write_failed', { cause: error });
  } finally {
    await rm(own, { force: true }).catch(() => undefined);
    // Goes only while it is empty: with the map, or anything else, in it this does nothing.
    if (isFolderNew) await rmdir(dirname(path)).catch(() => undefined);
  }
}
