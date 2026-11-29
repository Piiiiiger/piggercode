import { stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { configuration } from '@/configuration';

/** Where this machine keeps its agy logins: one HOME layout per login, named by its folder (Linux only). */
export function resolveAgyAccountsDir(): string {
  return join(configuration.happyHomeDir, 'agy-accounts');
}

/** Its presence is the whole fact; a dot name is never a login. */
const HOME_ADOPTED_MARKER = '.home-adopted';

/**
 * Whether agy's real home has joined this machine's logins as one of them (`adoptRealHome` in agyAccountLogin.ts).
 * From then on nothing lists, chooses or falls back to the real home's own login: every session runs on a listed
 * login, so a removed one stays removed. A marker that cannot be checked counts as there, for the same reason.
 */
export async function isAgyHomeAdopted(accountsDir: string): Promise<boolean> {
  return await stat(join(accountsDir, HOME_ADOPTED_MARKER)).then(
    () => true,
    (error: NodeJS.ErrnoException) => error.code !== 'ENOENT',
  );
}

/** Records that the real home has joined the logins. Creating the empty file is the one step. */
export async function markAgyHomeAdopted(accountsDir: string): Promise<void> {
  await writeFile(join(accountsDir, HOME_ADOPTED_MARKER), '', { mode: 0o600 });
}
