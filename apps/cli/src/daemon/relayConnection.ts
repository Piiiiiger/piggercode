import type { ManagedConnectionState } from '@piggercode/connection-supervisor';

import { redactMessageForLog } from '@/api/client/serializeAxiosErrorForLog';

/** Whether the running service is connected to the relay and, if the last attempt failed, why. */
export type RelayConnection = Readonly<{ connected: boolean; problem: string | null }>;

/**
 * The service's own record of its connection. Only the service knows: a command line
 * next to it can have other proxies and certificates than the service was started with.
 */
export function createRelayConnectionRecord(): Readonly<{
  read: () => RelayConnection;
  failed: (error: unknown) => void;
  changed: (state: ManagedConnectionState) => void;
}> {
  let current: RelayConnection = { connected: false, problem: null };
  const failed = (error: unknown): void => {
    current = { connected: false, problem: redactMessageForLog(error instanceof Error ? error.message : error) };
  };
  return {
    read: () => current,
    failed,
    changed: (state) => {
      if (state.phase === 'online') current = { connected: true, problem: null };
      else if (state.lastErrorMessage) failed(state.lastErrorMessage);
      // Every new attempt starts without an error: the last reason holds until the connection is up.
      else current = { connected: false, problem: current.problem };
    },
  };
}

/** What a person reads about a service without a connection; the sentence starts with the service. */
export function describeMissingRelayConnection(problem: string | null): string {
  return problem ? `is not connected to the relay: ${problem}` : 'is not connected to the relay yet';
}

export const RELAY_CONNECTION_ADVICE = 'The service does not read your shell\'s settings. If this computer needs a proxy or a certificate of its own, give it to the service too: '
  + 'https://github.com/Piiiiiger/piggercode/blob/pigger/docs/deployment.md#settings-of-a-computer';
