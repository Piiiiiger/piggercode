import { stringifySerializedJsonValue } from '@piggercode/protocol';
import { describe, expect, it } from 'vitest';

import { createDataKeyRpcClient, createRpcClient } from './rpcClient';
import { encryptDataKeyBase64 } from '../rpcCrypto';

describe('createDataKeyRpcClient', () => {
  it('forwards an explicit rpc timeout to the socket collector', async () => {
    const dataKey = new Uint8Array(32).fill(7);
    const rpcCalls: Array<{ method: string; params: unknown; timeoutMs?: number }> = [];
    const rpcCall = async <T = unknown>(method: string, params: unknown, timeoutMs?: number): Promise<T> => {
      rpcCalls.push({ method, params, timeoutMs });
      return {
        ok: true,
        result: encryptDataKeyBase64({ persisted: true }, dataKey),
      } as unknown as T;
    };

    const client = createDataKeyRpcClient({ rpcCall }, dataKey);
    await expect(client.call('daemon.directSessions.takeoverPersist', { sessionId: 'sess_1' }, 60_000)).resolves.toEqual({
      ok: true,
      result: { persisted: true },
    });

    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]?.method).toBe('daemon.directSessions.takeoverPersist');
    expect(rpcCalls[0]?.timeoutMs).toBe(60_000);
    expect(rpcCalls[0]?.params).toEqual(expect.any(String));
  });

  it('fails closed when rpc success payload has non-string encrypted result', async () => {
    const socket = {
      rpcCall: async () => ({ ok: true, result: 123 }),
    };

    const client = createDataKeyRpcClient(socket as any, new Uint8Array(32));
    const res = await client.call('session:permission', { approved: true });

    expect(res).toEqual({ ok: false, error: 'invalid-rpc-result', errorCode: undefined });
  });

  it('unwraps serialized JSON envelopes from encrypted rpc results', async () => {
    const dataKey = new Uint8Array(32).fill(7);
    const socket = {
      rpcCall: async () => ({
        ok: true,
        result: encryptDataKeyBase64(
          stringifySerializedJsonValue({
            ok: true,
            candidates: [{ remoteSessionId: 'sess-direct-core' }],
            nextCursor: null,
          }),
          dataKey,
        ),
      }),
    };

    const client = createDataKeyRpcClient(socket as any, dataKey);
    const res = await client.call('machine:daemon.directSessions.candidates.list', { providerId: 'claude' });

    expect(res).toEqual({
      ok: true,
      result: {
        ok: true,
        candidates: [{ remoteSessionId: 'sess-direct-core' }],
        nextCursor: null,
      },
    });
  });

  it('unwraps cli-style serialized JSON objects from encrypted rpc results', async () => {
    const dataKey = new Uint8Array(32).fill(9);
    const socket = {
      rpcCall: async () => ({
        ok: true,
        result: encryptDataKeyBase64(
          {
            __happierSerializedJsonValueV1: true,
            type: 'json',
            value: {
              ok: true,
              candidates: [{ remoteSessionId: 'sess-direct-core' }],
              nextCursor: null,
            },
          },
          dataKey,
        ),
      }),
    };

    const client = createDataKeyRpcClient(socket as any, dataKey);
    const res = await client.call('machine:daemon.directSessions.candidates.list', { providerId: 'claude' });

    expect(res).toEqual({
      ok: true,
      result: {
        ok: true,
        candidates: [{ remoteSessionId: 'sess-direct-core' }],
        nextCursor: null,
      },
    });
  });
});

describe('createRpcClient', () => {
  it('sends plain machine RPC values unchanged and accepts a plain response', async () => {
    const payload = { machineId: 'plain-machine', limit: 20 };
    const calls: Array<{ method: string; params: unknown; timeoutMs?: number }> = [];
    const rpcCall = async <T = unknown>(method: string, params: unknown, timeoutMs?: number): Promise<T> => {
      calls.push({ method, params, timeoutMs });
      return { ok: true, result: { candidates: [] } } as T;
    };
    const client = createRpcClient({ rpcCall }, { type: 'plain' });

    await expect(client.call('plain-machine:daemon.directSessions.candidatesList', payload, 60_000))
      .resolves.toEqual({ ok: true, result: { candidates: [] } });
    expect(calls).toEqual([{ method: 'plain-machine:daemon.directSessions.candidatesList', params: payload, timeoutMs: 60_000 }]);
  });
});
