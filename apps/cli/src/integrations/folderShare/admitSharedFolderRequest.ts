import { realpathSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { SCM_OPERATION_ERROR_CODES } from '@piggercode/protocol';

import { readSettings } from '@/persistence';
import { readRemoteCommandsEnabled } from '@/rpc/handlers/machineCommand/registerMachineCommandHandlers';

import { isWithin } from './sharedFolderMounts';
import { fromSharedFolderPath } from './sharedFolderPaths';
import { refuseSharedFolderRequest, type SharedFolderRefusal } from './sharedFolderRefusal';

const REMOTE_COMMANDS_OFF_MESSAGE =
  'Remote commands are turned off on the computer that shares this folder, so this server can neither read its source control nor search it. Turn them on in the app (that computer’s machine page).';

export async function realpathOrNull(path: string): Promise<string | null> {
  try {
    return await realpath(path);
  } catch {
    return null;
  }
}

/** The home as the folder shares name it (`registerFolderShareHandlers`). */
function realHomeDir(): string {
  try {
    return realpathSync(homedir());
  } catch {
    return homedir();
  }
}

/**
 * What a request of a server about a folder this computer shares passes before anything is run for it here
 * (`scm.sharedFolder.read`, `sharedFolder.search`): the Remote commands switch, which is what lets the account's other
 * machines run commands here, the folder's own share, and the place, which must be a real path inside the folder.
 * `folderReal` and `placeReal` are real paths; the folder may be a link to a place outside the home.
 */
export async function admitSharedFolderRequest(request: Readonly<{ folder: string; path: string }>): Promise<
  Readonly<{ home: string; folderReal: string; placeReal: string; refusal?: undefined }> | Readonly<{ refusal: SharedFolderRefusal }>
> {
  const refused = (...reason: Parameters<typeof refuseSharedFolderRequest>) => ({ refusal: refuseSharedFolderRequest(...reason) });
  if (!(await readRemoteCommandsEnabled())) {
    return refused(SCM_OPERATION_ERROR_CODES.COMMAND_FAILED, REMOTE_COMMANDS_OFF_MESSAGE, { code: 'shared_computer_commands_off' });
  }
  if (!((await readSettings()).sharedFolders ?? []).some((share) => share.folder === request.folder)) {
    return refused(SCM_OPERATION_ERROR_CODES.COMMAND_FAILED, 'The computer does not share that folder with this server any more.');
  }

  const home = realHomeDir();
  const folderNamed = join(home, request.folder);
  const folderReal = await realpathOrNull(folderNamed);
  if (folderReal === null) {
    return refused(SCM_OPERATION_ERROR_CODES.COMMAND_FAILED, 'The shared folder is missing on the computer that shares it.');
  }
  const placeNamed = fromSharedFolderPath(folderNamed, request.path);
  const placeReal = placeNamed === null ? null : await realpathOrNull(placeNamed);
  if (placeNamed === null || (placeReal !== null && !isWithin(placeReal, folderReal))) {
    return refused(SCM_OPERATION_ERROR_CODES.INVALID_PATH, 'That path leads out of the shared folder.');
  }
  if (placeReal === null) {
    return refused(SCM_OPERATION_ERROR_CODES.INVALID_PATH, 'There is no such folder in the shared folder.');
  }
  return { home, folderReal, placeReal };
}
