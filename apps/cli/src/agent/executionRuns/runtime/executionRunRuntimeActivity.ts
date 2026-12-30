import type { ExecutionRunState } from './executionRunTypes';
import type { SessionRuntimeActivityContribution } from '@/session/runtimeActivity/types';
import type { ExecutionRunBackendController } from '@/agent/executionRuns/controllers/types';
import { isExecutionRunActive } from '@piggercode/protocol';

export function readExecutionRunTurnInFlight(
  controller: ExecutionRunBackendController | undefined,
): boolean | undefined {
  if (!controller) return undefined;
  // Until provisioning finishes, a false provider-turn flag does not mean the admitted run is idle.
  return controller.childSessionId ? controller.turnInFlight : undefined;
}

export function deriveExecutionRunRuntimeActivityContribution(
  runs: ReadonlyMap<string, ExecutionRunState>,
  controllers: ReadonlyMap<string, ExecutionRunBackendController>,
): SessionRuntimeActivityContribution {
  let activeCount = 0;
  for (const run of runs.values()) {
    const turnInFlight = readExecutionRunTurnInFlight(controllers.get(run.runId));
    if (isExecutionRunActive({ status: run.status, runClass: run.runClass, turnInFlight })) activeCount += 1;
  }
  return activeCount > 0
    ? { state: 'active', activeCount }
    : { state: 'idle', activeCount: 0 };
}
