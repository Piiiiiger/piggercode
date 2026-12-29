import { realpath } from 'node:fs/promises';
import { resolve } from 'node:path';

import { isConnectedServiceStateRootWithin } from '../materialize/resolveConnectedServicePreviousStateRoot';
import { resolveConnectedServiceHomesDir } from './resolveConnectedServiceHomeDir';

async function realpathOrNull(path: string): Promise<string | null> {
  try {
    return await realpath(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** Whether a folder is one PiggerCode keeps for an account, also when it is named through a link. */
export async function isConnectedServiceAccountHome(params: Readonly<{
  activeServerDir: string;
  path: string;
}>): Promise<boolean> {
  const homesDir = resolve(resolveConnectedServiceHomesDir(params));
  if (isConnectedServiceStateRootWithin(homesDir, resolve(params.path))) return true;
  const [realHomesDir, realPath] = await Promise.all([realpathOrNull(homesDir), realpathOrNull(params.path)]);
  return realHomesDir !== null && realPath !== null && isConnectedServiceStateRootWithin(realHomesDir, realPath);
}
