import type { CatalogAgentId } from '@/backends/types';
import type { TrackedSession } from '@/daemon/types';
import type { ConnectedServiceId, StopSessionResult } from '@piggercode/protocol';

type DeletedCredentialBinding = Readonly<{ serviceId: ConnectedServiceId; profileId: string }>;
type DeletedCredentialTarget = Readonly<{ pid: number; agentId: CatalogAgentId }>;

/** A session that may still run on the login, with what came of letting it go: how its stop ended, or what was thrown. */
type UnsettledTarget = Readonly<{ target: DeletedCredentialTarget; reason: unknown }>;

export class ConnectedServiceCredentialDeletionNotSettledError extends Error {
  constructor(
    readonly binding: DeletedCredentialBinding,
    readonly unsettled: readonly UnsettledTarget[],
  ) {
    const sessions = unsettled.map(({ target, reason }) => `pid ${target.pid} (${describe(reason)})`).join(', ');
    super(`A deleted ${binding.serviceId} login may still be in use: ${sessions}`);
    this.name = 'ConnectedServiceCredentialDeletionNotSettledError';
  }
}

function describe(reason: unknown): string {
  return reason instanceof Error ? reason.message : JSON.stringify(reason);
}

/**
 * A deleted login must not stay in use: every session that runs on it has to be let go of before the
 * deletion counts as done. One that could not be does not keep the others on the login; it is thrown
 * at the end, and whoever asked tries again with the sessions of that moment.
 */
export async function settleConnectedServiceCredentialDeletion(params: Readonly<{
  binding: DeletedCredentialBinding;
  affectedTargets: ReadonlyArray<DeletedCredentialTarget>;
  pidToTrackedSession: ReadonlyMap<number, TrackedSession>;
  releaseSession: (tracked: TrackedSession) => StopSessionResult | Promise<StopSessionResult>;
}>): Promise<void> {
  const unsettled: UnsettledTarget[] = [];
  for (const target of params.affectedTargets) {
    const tracked = params.pidToTrackedSession.get(target.pid);
    if (!tracked) {
      // Ended, or gone on under the pid of its runner when only the wrapper around that ended.
      unsettled.push({ target, reason: 'no longer followed under this pid' });
      continue;
    }
    try {
      const stopResult = await params.releaseSession(tracked);
      const hasEnded = stopResult.status === 'stopped'
        || (stopResult.status === 'not_found' && params.pidToTrackedSession.get(target.pid) !== tracked);
      if (!hasEnded) unsettled.push({ target, reason: stopResult });
    } catch (error) {
      unsettled.push({ target, reason: error });
    }
  }
  if (unsettled.length > 0) throw new ConnectedServiceCredentialDeletionNotSettledError(params.binding, unsettled);
}
