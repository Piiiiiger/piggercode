import { RPC_METHODS } from './rpc.js';

/** How long the app waits for a source control call to a machine. */
export const SCM_RPC_TIMEOUT_MS = 30_000;
/** A commit's diff may take longer than the other calls. */
export const SCM_DIFF_COMMIT_RPC_TIMEOUT_MS = 120_000;

/** How long the app waits for this source control method; a machine that passes the call on answers before then. */
export function resolveScmRpcTimeoutMs(method: string): number {
  return method === RPC_METHODS.SCM_DIFF_COMMIT ? SCM_DIFF_COMMIT_RPC_TIMEOUT_MS : SCM_RPC_TIMEOUT_MS;
}
