/** How a machine call ends when its time is up: before it was sent, or while it waited for the answer. */
export function machineRpcTimeoutError(): Error {
  return Object.assign(new Error('Machine RPC call timeout'), { code: 'MACHINE_RPC_TIMEOUT' });
}

/**
 * The time a stage of a machine call may take: its own `budgetMs`, cut to what the call's deadline (`deadlineAtMs`,
 * when the whole call must be over) leaves; without a deadline, its own. Once the deadline has passed no stage starts:
 * this throws `MACHINE_RPC_TIMEOUT` instead.
 */
export function machineRpcStageBudgetMs(budgetMs: number, deadlineAtMs: number | undefined): number {
  if (deadlineAtMs === undefined) return budgetMs;
  const leftMs = deadlineAtMs - Date.now();
  if (leftMs <= 0) throw machineRpcTimeoutError();
  return Math.min(budgetMs, leftMs);
}

/**
 * Runs `requests` with a signal that aborts when the deadline passes, since a request's own timeout does not bound its
 * whole time (Axios restarts its `timeout` while an answer keeps coming in). A failure once the deadline has passed is
 * `MACHINE_RPC_TIMEOUT`, also when it comes before the abort does (timers due together run in any order, and a busy
 * loop runs them late). Without a deadline the signal never aborts.
 */
export async function withinMachineRpcDeadline<T>(
  deadlineAtMs: number | undefined,
  requests: (signal: AbortSignal | undefined) => Promise<T>,
): Promise<T> {
  if (deadlineAtMs === undefined) return requests(undefined);
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), machineRpcStageBudgetMs(Number.POSITIVE_INFINITY, deadlineAtMs));
  try {
    return await requests(deadline.signal);
  } catch (error) {
    throw deadline.signal.aborted || Date.now() >= deadlineAtMs ? machineRpcTimeoutError() : error;
  } finally {
    clearTimeout(timer);
  }
}
