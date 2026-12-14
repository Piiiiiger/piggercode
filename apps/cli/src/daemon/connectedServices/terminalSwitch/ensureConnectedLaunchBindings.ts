import {
  TerminalAccountLaunchResponseV1Schema,
  type ConnectedServiceBindingsV1,
  type TerminalAccountAssignmentV1,
  type TerminalAccountLaunchRequestV1,
} from '@piggercode/protocol';

import { parseSessionConnectedServicesBindingsJson } from '@/agent/runtime/sessionConnectedServicesBindingsEnv';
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

/**
 * A Codex or Claude session typed in a terminal runs in that terminal's own process, which may not use subscription
 * accounts (only the daemon does: `requires_daemon`), and never runs on the machine's own CLI login: it runs on a
 * PiggerCode account its bindings name (an API-key account), or it does not start and says where to start it.
 * Other agents' bindings are returned unchanged.
 */
export function requireDirectLaunchAccount(
  agentId: string,
  bindings: ConnectedServiceBindingsV1 | null,
): ConnectedServiceBindingsV1 | null {
  if (!isTerminalSwitchAgentId(agentId)) return bindings;
  if (bindingsNameConnectedAccount(agentId, bindings)) return bindings;
  const agentName = agentId === 'codex' ? 'Codex' : 'Claude';
  throw new TerminalAccountLaunchRefusedError(
    `${agentName} sessions run only on PiggerCode accounts, and only the PiggerCode daemon can use subscription `
    + `accounts: start this session from the PiggerCode app, or with \`piggercode session create --backend ${agentId}\`. `
    + 'To run it in this terminal, choose an API-key account with --auth cs:<id>.',
  );
}

/**
 * Whether a session typed in a terminal already runs on accounts its parent chose: the bindings a PiggerCode parent
 * put in its environment (`PIGGERCODE_SESSION_CONNECTED_SERVICES_BINDINGS_JSON`). For Codex and Claude they count
 * only when they name one of the agent's own accounts: `piggercode codex` typed inside a Claude session inherits the
 * Claude account, which Codex cannot use, so it chooses its own (or does not start) instead of running on the
 * machine's own CLI login.
 */
export function inheritsDirectLaunchAccount(agentId: string, inheritedBindingsJson: string | undefined): boolean {
  if (!inheritedBindingsJson) return false;
  if (!isTerminalSwitchAgentId(agentId)) return true;
  return bindingsNameConnectedAccount(agentId, parseSessionConnectedServicesBindingsJson(inheritedBindingsJson));
}
