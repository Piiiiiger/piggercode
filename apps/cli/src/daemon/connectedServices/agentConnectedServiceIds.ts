import { AGENTS_CORE } from '@piggercode/agents';

/**
 * The connected services an agent launches with: its own subscription logins and API keys (none for an agent id the
 * catalog does not know). A launch of the agent uses only these. A binding for another provider's service (a
 * hand-written `--auth-json`, an action request) is ignored wherever the launch's account is decided: the daemon's
 * broker and materializer, and an execution run's selection.
 */
export function agentConnectedServiceIds(agentId: string): ReadonlySet<string> {
  const agent = Object.prototype.hasOwnProperty.call(AGENTS_CORE, agentId)
    ? AGENTS_CORE[agentId as keyof typeof AGENTS_CORE]
    : null;
  return new Set(agent?.connectedServices?.supportedServiceIds ?? []);
}
