import { SCM_OPERATION_ERROR_CODES, resolveScmRpcTimeoutMs } from '@piggercode/protocol';
import { isRpcMethodNotAvailableError, isRpcMethodNotFoundError } from '@piggercode/protocol/rpcErrors';

import type { Credentials } from '@/persistence';
import type { FilesystemAccessPolicy } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { callExactMachineRpc } from '@/session/transport/rpc/machineRpc';
import { logger } from '@/ui/logger';

import type { SharedFolderLocation } from './sharedFolderHealth';
import type { SharedFolderMount } from './sharedFolderMounts';
import { refuseSharedFolderRequest as refused, type SharedFolderRefusal } from './sharedFolderRefusal';

/** Left for an answer to travel back before its caller stops waiting for it (`resolveScmRpcTimeoutMs`). */
const ANSWER_RETURN_MS = 5_000;

const RESTRICTED_ACCESS_MESSAGE =
  'This server limits the folders its sessions may use, so it neither shows source control nor searches in folders other computers share here.';

/** When a question asked at `startedAtMs` must have its answer. */
export function sharedFolderDeadline(method: string, startedAtMs: number): number {
  return startedAtMs + resolveScmRpcTimeoutMs(method) - ANSWER_RETURN_MS;
}

/** A server that limits the folders its sessions may use cannot hold another computer to that: it asks none. */
export function refuseUnderRestrictedAccess(accessPolicy: FilesystemAccessPolicy): SharedFolderRefusal | null {
  return accessPolicy.kind === 'osUser'
    ? null
    : refused(SCM_OPERATION_ERROR_CODES.COMMAND_FAILED, RESTRICTED_ACCESS_MESSAGE, { code: 'scm_shared_restricted' });
}

/** The computer that shares the folder at `location`, while it can be asked. */
export function sharingComputerAt(location: SharedFolderLocation):
  | Readonly<{ mount: SharedFolderMount; path: string; machineId: string; refusal?: undefined }>
  | Readonly<{ refusal: SharedFolderRefusal }> {
  if (location.kind === 'notConnected') {
    return { refusal: refused(SCM_OPERATION_ERROR_CODES.COMMAND_FAILED, location.problem, location.failureReason) };
  }
  const { mount, path, machineId } = location;
  if (machineId !== null) return { mount, path, machineId };
  return {
    refusal: refused(
      SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
      `The computer ${mount.label}, which shares this folder, is not one this server knows. Share the folder again from it.`,
      { code: 'shared_computer_unknown', params: { computer: mount.label } },
    ),
  };
}

function unreachable(computer: string, error: unknown): SharedFolderRefusal {
  const errorCode = SCM_OPERATION_ERROR_CODES.COMMAND_FAILED;
  if (isRpcMethodNotAvailableError(error) || isRpcMethodNotFoundError(error)) {
    return refused(
      errorCode,
      `The computer ${computer}, which shares this folder, cannot answer now: it is asleep or offline, or its PiggerCode is too old for this (update it there).`,
      { code: 'shared_computer_unavailable', params: { computer } },
    );
  }
  if (typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'MACHINE_RPC_TIMEOUT') {
    return refused(
      errorCode,
      `The computer ${computer}, which shares this folder, did not answer in time. Try again.`,
      { code: 'shared_computer_timeout', params: { computer } },
    );
  }
  const message = error instanceof Error ? error.message : String(error);
  return refused(errorCode, `The computer ${computer}, which shares this folder, could not be asked: ${message.replace(/\s+/g, ' ').trim()}`);
}

export type MachineCall = (params: Parameters<typeof callExactMachineRpc>[0]) => Promise<unknown>;

/** Asks the computer that shares a folder here, whose own disk answers in a moment what takes minutes over the mount. */
export async function askSharingComputer<T>(args: Readonly<{
  computer: Readonly<{ mount: SharedFolderMount; machineId: string }>;
  credentials: Credentials;
  method: string;
  request: unknown;
  /** The answer as this version reads it, null when it cannot. */
  parse: (answer: unknown) => T | null;
  deadlineAtMs: number;
  /** Ends the question, and what the computer runs for it, once nobody waits for the answer. */
  signal?: AbortSignal;
  callMachine?: MachineCall;
}>): Promise<Readonly<{ answer: T; refusal?: undefined }> | Readonly<{ answer?: undefined; refusal: SharedFolderRefusal }>> {
  const { mount, machineId } = args.computer;
  let given: unknown;
  try {
    given = await (args.callMachine ?? callExactMachineRpc)({
      credentials: args.credentials,
      machineId,
      method: args.method,
      request: args.request,
      timeoutMs: null,
      deadlineAtMs: args.deadlineAtMs,
      ...(args.signal ? { signal: args.signal } : {}),
    });
  } catch (error) {
    logger.debug(`[SHARED FOLDERS] ${args.method} for a folder ${mount.label} shares could not be asked of it`, error);
    return { refusal: unreachable(mount.label, error) };
  }
  const answer = args.parse(given);
  if (answer !== null) return { answer };
  return {
    refusal: refused(
      SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
      `The computer ${mount.label} answered in a form this server cannot read. Update PiggerCode on both.`,
      { code: 'shared_computer_outdated', params: { computer: mount.label } },
    ),
  };
}
