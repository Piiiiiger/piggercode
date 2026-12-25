import {
  TerminalAccountLaunchResponseV1Schema,
  type ConnectedServiceBindingsV1,
  type TerminalAccountAssignmentV1,
  type TerminalAccountLaunchRequestV1,
} from '@piggercode/protocol';

import { requestDaemonTerminalAccountLaunch } from '@/daemon/controlClient';
import {
  bindingsNameConnectedAccount,
  isTerminalSwitchAgentId,
} from '@/daemon/connectedServices/terminalSwitch/terminalConnectedAccountBroker';

/** A Codex or Claude launch that no PiggerCode account can run now; the message says why. */
export class TerminalAccountLaunchRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TerminalAccountLaunchRefusedError';
  }
}

/**
 * Codex and Claude never run on the machine's own CLI login (the owner's decision, 2026-12-14). For an execution
 * run (an auditor, a delegated run), which the daemon materializes but does not start, bindings that name no
 * connected account of the agent's own services are replaced by the account the daemon's terminal account broker
 * chooses, as for the sessions the daemon starts; when it cannot choose one the launch fails. Other agents' bindings
 * are returned unchanged.
 */
export async function ensureConnectedLaunchBindings(params: Readonly<{
  agentId: string;
  bindings: ConnectedServiceBindingsV1 | null;
  launchKey: string;
  assignment?: TerminalAccountAssignmentV1 | null;
  /** The daemon control route; tests replace the transport. */
  requestLaunch?: (request: TerminalAccountLaunchRequestV1) => Promise<unknown>;
}>): Promise<ConnectedServiceBindingsV1 | null> {
  const agentId = params.agentId;
  if (!isTerminalSwitchAgentId(agentId)) return params.bindings;
  if (bindingsNameConnectedAccount(agentId, params.bindings)) return params.bindings;

  const raw = await (params.requestLaunch ?? requestDaemonTerminalAccountLaunch)({
    agentId,
    launchKey: params.launchKey,
    ...(params.assignment ? { assignment: params.assignment } : {}),
  });
  const parsed = TerminalAccountLaunchResponseV1Schema.safeParse(raw);
  if (!parsed.success) {
    const detail = raw && typeof raw === 'object' && typeof (raw as { error?: unknown }).error === 'string'
      ? (raw as { error: string }).error
      : 'unexpected answer';
    throw new TerminalAccountLaunchRefusedError(
      `PiggerCode could not choose an account for this ${agentId === 'codex' ? 'Codex' : 'Claude'} launch: the `
      + `PiggerCode daemon on this machine did not answer (${detail}). It must be running to start ${agentId}.`,
    );
  }
  if (!parsed.data.ok) throw new TerminalAccountLaunchRefusedError(parsed.data.errorMessage);
  return parsed.data.bindings;
}
