import { agent, methods, PROTOCOL_VERSION } from '@agentclientprotocol/sdk';
import { describe, expect, it } from 'vitest';

import { createAcpClientConnection } from '../createAcpClientConnection';

const objectWithStringValue = {
  parse(value: unknown): { value: string } {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Expected object params');
    }
    const candidate = (value as Record<string, unknown>).value;
    if (typeof candidate !== 'string') {
      throw new Error('Expected string value');
    }
    return { value: candidate };
  },
};

describe('createAcpClientConnection', () => {
  it('uses the public app API for a long-lived standard ACP connection', async () => {
    const updates: string[] = [];
    const testAgent = agent({ name: 'connection-test-agent' })
      .onRequest(methods.agent.initialize, () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {},
        authMethods: [],
      }))
      .onRequest(methods.agent.session.new, async (context) => {
        await context.client.notify(methods.client.session.update, {
          sessionId: 'session-1',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'ready' },
          },
        });
        return { sessionId: 'session-1' };
      });

    const connection = createAcpClientConnection({
      name: 'connection-test-client',
      transport: testAgent,
      handlers: {
        requestPermission: () => ({ outcome: { outcome: 'cancelled' } }),
        sessionUpdate: (notification) => {
          const update = notification.update;
          if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
            updates.push(update.content.text);
          }
        },
      },
    });

    try {
      const initialized = await connection.peer.initialize({
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
      });
      const session = await connection.peer.newSession({ cwd: '/workspace', mcpServers: [] });

      expect(initialized.protocolVersion).toBe(PROTOCOL_VERSION);
      expect(session.sessionId).toBe('session-1');
      expect(updates).toEqual(['ready']);
    } finally {
      connection.close();
      await connection.closed;
    }
  });

  it('exposes one provider-neutral outgoing custom request peer', async () => {
    const testAgent = agent({ name: 'outgoing-extension-test-agent' })
      .onRequest('example/models', objectWithStringValue, (context) => ({
        model: context.params.value,
      }));
    const connection = createAcpClientConnection({
      name: 'outgoing-extension-test-client',
      transport: testAgent,
      handlers: {
        requestPermission: () => ({ outcome: { outcome: 'cancelled' } }),
        sessionUpdate: () => {},
      },
    });

    try {
      await expect(connection.peer.requestExtension<{ model: string }>(
        'example/models',
        { value: 'model-1' },
      )).resolves.toEqual({ model: 'model-1' });
    } finally {
      connection.close();
      await connection.closed;
    }
  });

  it('returns method-not-found for an unregistered outgoing extension', async () => {
    const connection = createAcpClientConnection({
      name: 'unknown-extension-test-client',
      transport: agent({ name: 'unknown-extension-test-agent' }),
      handlers: {
        requestPermission: () => ({ outcome: { outcome: 'cancelled' } }),
        sessionUpdate: () => {},
      },
    });

    try {
      await expect(connection.peer.requestExtension('example/missing', {}))
        .rejects.toMatchObject({ code: -32601 });
    } finally {
      connection.close();
      await connection.closed;
    }
  });
});
