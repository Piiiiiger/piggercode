import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import {
  FolderShareAcceptResponseSchema,
  FolderShareAddRequestSchema,
  FolderShareRemoveRequestSchema,
  type FolderShareAcceptResponse,
  type FolderShareListResponse,
  type FolderShareMutationResponse,
  type SharedFolderSearchResponse,
} from '@piggercode/protocol';
import { RPC_METHODS } from '@piggercode/protocol/rpc';

import type { RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import { configuration } from '@/configuration';
import { answerFolderShareAccept } from '@/integrations/folderShare/acceptRequest';
import { createComputerShares, type AcceptOnServer, type ComputerShares } from '@/integrations/folderShare/computerShares';
import { clearWithdrawnPersistentMountsUntilDone, WITHDRAW_LOCK_WAIT_MS } from '@/integrations/folderShare/persistentMount';
import { serveSharedFolderSearch } from '@/integrations/folderShare/serveSharedFolderSearch';
import { osServeSystem } from '@/integrations/folderShare/serveSystem';
import { readRemoteCommandsEnabled } from '@/rpc/handlers/machineCommand/registerMachineCommandHandlers';
import type { Credentials } from '@/persistence';
import { callMachineRpc } from '@/session/transport/rpc/machineRpc';
import { logger } from '@/ui/logger';

/**
 * How long the answer to an agreement change waits for the clean-up of withdrawn mounts: its first pass over
 * one busy mount (WITHDRAW_LOCK_WAIT_MS), well inside the 20 s the computer's call allows.
 */
const WITHDRAW_FIRST_PASS_MS = WITHDRAW_LOCK_WAIT_MS + 1_000;

/**
 * Shared folders on this machine's daemon (`folderShare.ts` in the protocol). As a computer, the app's
 * machine screen lists, adds and removes the folders it shares; `computerShares.ts` owns them and their
 * connections, which start with this registration and end when it is disposed. A server it shares a folder
 * with may ask it to search there (`serveSharedFolderSearch.ts`). As a server, other machines of the account
 * ask it to accept their key (`acceptRequest.ts`).
 */
export function registerFolderShareHandlers(params: Readonly<{
  rpcHandlerManager: RpcHandlerRegistrar;
  machineId: string;
  machineName: string;
  /** The account credentials this daemon reaches other machines with; null leaves servers unreachable. */
  credentials: Credentials | null;
  /** Test seam: the computer's shares, instead of the ones kept in this machine's settings. */
  shares?: ComputerShares;
}>): Readonly<{ dispose: () => Promise<void> }> {
  // Made on first use, after the daemon's configuration is in place, not while it is being built.
  let created: ComputerShares | null = params.shares ?? null;
  const shares = (): ComputerShares => created ??= createComputerShares({
    machineId: params.machineId,
    machineName: params.machineName,
    homeDir: realHomeDir(),
    stateDir: join(configuration.happyHomeDir, 'shared-folders'),
    acceptOnServer: createAcceptOnServer(params.credentials),
    // Remote commands are the consent for the account's other machines to run commands here;
    // a server this computer shares folders with then also gets `ssh <computer>`.
    shellAllowed: readRemoteCommandsEnabled,
  });

  // As a server: a share stopped or moved ends its persistent mount once the agreement no longer names its
  // place (`persistentMount.ts`); also when the daemon starts, for a withdrawal it accepted before a restart.
  // One runner at a time: a change while it runs makes it go once more.
  let disposed = false;
  let clearing: Promise<void> | null = null;
  let clearAgain = false;
  const clearWithdrawnMounts = (): Promise<void> => {
    if (process.platform !== 'linux') return Promise.resolve();
    if (clearing) {
      clearAgain = true;
      return clearing;
    }
    const run = async () => {
      do {
        clearAgain = false;
        await clearWithdrawnPersistentMountsUntilDone({
          homeDir: homedir(),
          happyHomeDir: configuration.happyHomeDir,
          system: osServeSystem,
          stopped: () => disposed,
          onEnded: (mountPoint) => logger.infoFile('[SHARED FOLDERS] Ended the mount of a share stopped or moved', { mountPoint }),
          onFailed: (reason) => logger.warn('[SHARED FOLDERS] Could not end the mount of a share stopped or moved; trying again', { reason }),
        });
      } while (clearAgain && !disposed);
    };
    clearing = run()
      .catch((error) => {
        logger.warn('[SHARED FOLDERS] Could not end the mounts of stopped shares', { error: String(error) });
      })
      .finally(() => {
        clearing = null;
      });
    return clearing;
  };

  params.rpcHandlerManager.registerHandler<unknown, FolderShareListResponse>(
    RPC_METHODS.DAEMON_FOLDER_SHARE_LIST,
    async () => await shares().list(),
  );
  params.rpcHandlerManager.registerHandler<unknown, FolderShareMutationResponse>(
    RPC_METHODS.DAEMON_FOLDER_SHARE_ADD,
    async (raw) => {
      const parsed = FolderShareAddRequestSchema.safeParse(raw);
      if (!parsed.success) return { ok: false, errorCode: 'invalid_request', error: 'Invalid shared-folder request.' };
      return await shares().add(parsed.data);
    },
  );
  params.rpcHandlerManager.registerHandler<unknown, FolderShareMutationResponse>(
    RPC_METHODS.DAEMON_FOLDER_SHARE_REMOVE,
    async (raw) => {
      const parsed = FolderShareRemoveRequestSchema.safeParse(raw);
      if (!parsed.success) return { ok: false, errorCode: 'invalid_request', error: 'Invalid shared-folder request.' };
      return await shares().remove(parsed.data);
    },
  );
  params.rpcHandlerManager.registerHandler<unknown, SharedFolderSearchResponse>(
    RPC_METHODS.SHARED_FOLDER_SEARCH,
    async (raw: unknown, _legacyLocalOptions?: undefined, context?: RpcHandlerContext) =>
      await serveSharedFolderSearch(raw, context?.signal),
  );
  params.rpcHandlerManager.registerHandler<unknown, FolderShareAcceptResponse>(
    RPC_METHODS.DAEMON_FOLDER_SHARE_ACCEPT,
    async (raw) => {
      const answer = await answerFolderShareAccept(raw);
      logger.infoFile(answer.ok
        ? '[SHARED FOLDERS] Accepted a computer’s key for shared folders'
        : `[SHARED FOLDERS] Declined shared folders: ${answer.errorCode}`);
      if (answer.ok) {
        // The first pass within the answer (it waits at most WITHDRAW_LOCK_WAIT_MS for a busy mount), so the
        // computer's next connection, or another computer taking the place, finds the old mount gone.
        await Promise.race([clearWithdrawnMounts(), new Promise((resolve) => setTimeout(resolve, WITHDRAW_FIRST_PASS_MS))]);
      }
      return answer;
    },
  );

  void clearWithdrawnMounts();
  void Promise.resolve()
    .then(() => shares().start())
    .catch((error) => {
      logger.debug('[SHARED FOLDERS] Could not start the shared folders', { error: String(error) });
    });
  return {
    dispose: async () => {
      disposed = true;
      created?.stop();
    },
  };
}

function createAcceptOnServer(credentials: Credentials | null): AcceptOnServer {
  return async (serverMachineId, request) => {
    if (!credentials) return 'unavailable';
    let response: unknown;
    try {
      response = await callMachineRpc({
        credentials,
        machineId: serverMachineId,
        method: RPC_METHODS.DAEMON_FOLDER_SHARE_ACCEPT,
        request,
      });
    } catch (error) {
      logger.debug('[SHARED FOLDERS] The server did not answer', { error: String(error) });
      return 'unavailable';
    }
    // A server without this method (older PiggerCode) answers with something else.
    const parsed = FolderShareAcceptResponseSchema.safeParse(response);
    return parsed.success ? parsed.data : 'unavailable';
  };
}

function realHomeDir(): string {
  try {
    return realpathSync(homedir());
  } catch {
    return homedir();
  }
}
