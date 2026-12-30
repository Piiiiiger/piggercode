import { resolveExecutionRunIntentProfile } from '@/agent/executionRuns/profiles/intentRegistry';
import { buildExecutionRunProfileStartParams } from '@/agent/executionRuns/runtime/buildExecutionRunProfileStartParams';
import type { ExecutionRunState } from '@/agent/executionRuns/runtime/executionRunTypes';

export function getExecutionRunAvailableActionIds(run: ExecutionRunState): readonly string[] {
  const profile = resolveExecutionRunIntentProfile(run.intent);
  if (!profile.listAvailableActionIds) return [];

  return profile.listAvailableActionIds({
    start: buildExecutionRunProfileStartParams(run),
    structuredMeta: run.structuredMeta ?? null,
  });
}
