import { SPAWN_SESSION_ERROR_CODES } from '@piggercode/protocol';
import { RPC_METHODS } from '@piggercode/protocol/rpc';
import { describe, expect, it, vi } from 'vitest';

import { registerMachineRpcHandlers } from './rpcHandlers';

describe('a start from the messages of another session', () => {
  const sourceContext = { v: 1, kind: 'session_replay', sourceSessionId: 'sess_source', forkPoint: { type: 'latest' } };

  it.each([
    ['a new session', { sourceContext }],
    ['a reopened session', { type: 'resume-session', sessionId: 'sess_existing', sourceContext }],
    ['a form of it this version does not know', { sourceContext: { v: 2 } }],
  ])('is refused, not opened without them: %s', async (_name, request) => {
    const spawnSession = vi.fn(async () => ({ type: 'success', sessionId: 'sess_new' } as const));
    const registered = new Map<string, (params: unknown) => Promise<unknown>>();
    registerMachineRpcHandlers({
      rpcHandlerManager: {
        registerHandler: (method: string, handler: (params: unknown) => Promise<unknown>) => {
          registered.set(method, handler);
        },
      } as any,
      handlers: { spawnSession, stopSession: async () => true, requestShutdown: () => {} },
    });

    for (const method of [RPC_METHODS.SPAWN_HAPPY_SESSION, RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE]) {
      await expect(registered.get(method)!({
        type: 'spawn-in-directory',
        directory: '/repo',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        ...request,
      })).resolves.toEqual({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
        errorMessage: expect.stringContaining('messages of another session'),
      });
    }
    expect(spawnSession).not.toHaveBeenCalled();
  });
});
