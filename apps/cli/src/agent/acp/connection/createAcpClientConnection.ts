import { AgentApp, client } from '@agentclientprotocol/sdk';

import { AcpAgentPeer } from './AcpAgentPeer';
import { registerAcpClientHandlers } from './registerAcpClientHandlers';
import type { AcpClientConnectionOptions } from './types';

export type AcpClientConnection = Readonly<{
  peer: AcpAgentPeer;
  signal: AbortSignal;
  closed: Promise<void>;
  close: (error?: unknown) => void;
}>;

export function createAcpClientConnection(
  options: AcpClientConnectionOptions,
): AcpClientConnection {
  const app = client({ name: options.name });
  registerAcpClientHandlers({ app, handlers: options.handlers });

  const connection = options.transport instanceof AgentApp
    ? app.connect(options.transport)
    : app.connect(options.transport);
  return {
    peer: new AcpAgentPeer(connection.agent, connection.signal, options.isAuthenticationSetupFailure),
    signal: connection.signal,
    closed: connection.closed,
    close: (error?: unknown) => connection.close(error),
  };
}
