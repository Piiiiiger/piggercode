import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ReadinessProbeResult } from '@piggercode/connection-supervisor';
import { SOCKET_RPC_EVENTS } from '@piggercode/protocol/socketRpc';
import { ApiSessionClient } from './session/sessionClient';
import { decodeBase64, decrypt, encodeBase64, encrypt } from './encryption';
import { __resetToolTraceForTests } from '@/agent/tools/trace/toolTrace';
import {
    bindApiSessionSocketPairMock,
    createApiSessionSocketStub,
    flushApiSessionClientMessageCommitQueue,
    resolveApiSessionSocketDefaultAck,
} from '@/testkit/backends/apiSessionSocketHarness';
import { createMockSession, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createEnvKeyScope } from '@/testkit/env/envScope';

// Use vi.hoisted to ensure mock function is available when vi.mock factory runs
const { mockIo } = vi.hoisted(() => ({
    mockIo: vi.fn(),
}));
const { mockFetchSessionSystemRecordHttp, mockUpsertSessionSystemRecordHttp } = vi.hoisted(() => ({
    mockFetchSessionSystemRecordHttp: vi.fn(),
    mockUpsertSessionSystemRecordHttp: vi.fn(),
}));

let mockSocket: any;
let mockUserSocket: any;

vi.mock('socket.io-client', () => ({
    io: mockIo
}));

vi.mock('@/session/transport/http/sessionSystemRecordsHttp', () => ({
    upsertSessionSystemRecord: (...args: unknown[]) => mockUpsertSessionSystemRecordHttp(...args),
}));

vi.mock('./session/connection/createSessionSocketTransport', () => ({
    createSessionSocketTransport: () => ({
        socket: mockSocket,
        transport: {
            connect: async () => {},
            disconnect: async () => {
                mockSocket.disconnect();
            },
            destroy: async () => {
                mockSocket.removeAllListeners();
            },
            isConnected: () => true,
            onConnected: () => () => {},
            onDisconnected: () => () => {},
            onError: () => () => {},
        },
    }),
}));

vi.mock('@piggercode/connection-supervisor', () => ({
    DEFAULT_MANAGED_CONNECTION_POLICY: {},
    createManagedConnectionSupervisor: (params: {
        createTransport: () => unknown;
        onStateChange?: (state: { phase: string }) => Promise<void> | void;
        onConnected?: () => Promise<void> | void;
        onDisconnected?: () => Promise<void> | void;
        onAuthFailed?: () => Promise<void> | void;
    }) => {
        let transport: {
            disconnect?: () => Promise<void> | void;
            destroy?: () => Promise<void> | void;
        } | null = null;

        return {
            getState: () => ({
                phase: 'online',
                reason: null,
                attempt: 0,
                nextRetryAt: null,
                lastConnectedAt: Date.now(),
                lastDisconnectedAt: null,
                lastErrorMessage: null,
            }),
            reportProbeResult: vi.fn(),
            start: async () => {
                params.onStateChange?.({ phase: 'connecting' });
                transport = params.createTransport() as typeof transport;
                params.onStateChange?.({ phase: 'online' });
                await params.onConnected?.();
            },
            stop: async () => {
                await transport?.disconnect?.();
                await transport?.destroy?.();
                params.onStateChange?.({ phase: 'offline' });
            },
        };
    },
}));

function createMockSocket() {
    return createApiSessionSocketStub() as any;
}

function createConfiguredSocket(
    options: Parameters<typeof createApiSessionSocketStub>[0] = {},
): any {
    return createApiSessionSocketStub(options) as any;
}

function replaceSocketPair(params: {
    sessionSocket?: any;
    userSocket?: any;
    fallbackSocket?: any;
} = {}): void {
    mockSocket = params.sessionSocket ?? createMockSocket();
    mockUserSocket = params.userSocket ?? createMockSocket();

    bindApiSessionSocketPairMock(mockIo, {
        sessionSocket: mockSocket,
        userSocket: mockUserSocket,
        fallbackSocket: params.fallbackSocket ?? mockSocket,
    });
}

function connectSessionSocket(socket: any = mockSocket): any {
    socket.connected = true;
    return socket;
}

function expectSocketHandler(
    socket: any,
    event: string,
): (...args: unknown[]) => void {
    const handler =
        typeof socket.getHandler === 'function'
            ? socket.getHandler(event)
            : socket.on?.mock?.calls?.find((call: any[]) => call[0] === event)?.[1];
    expect(typeof handler).toBe('function');
    return handler;
}

async function flushClientQueue(client: ApiSessionClient): Promise<void> {
    await flushApiSessionClientMessageCommitQueue(client as any);
}

function getSocketMessageEmitCalls(socket: any): any[][] {
    return socket.emit.mock.calls.filter((call: any[]) => call[0] === 'message');
}

function getSocketMessageAckCalls(socket: any): any[][] {
    return socket.emitWithAck.mock.calls.filter((call: any[]) => call[0] === 'message');
}

function getSocketEventCalls(socket: any, event: string): any[][] {
    return socket.emit.mock.calls.filter((call: any[]) => call[0] === event);
}

function getSocketVolatileEventCalls(socket: any, event: string): any[][] {
    return socket.volatile?.emit?.mock?.calls?.filter((call: any[]) => call[0] === event) ?? [];
}

function getCommittedMessagePayloads(socket: any): any[] {
    return [
        ...getSocketMessageAckCalls(socket).map(([, payload]) => payload),
        ...getSocketMessageEmitCalls(socket).map(([, payload]) => payload),
    ];
}

function getLastCommittedMessagePayload(socket: any = mockSocket): any {
    return getCommittedMessagePayloads(socket).at(-1);
}

function decryptOutboundMessagePayload(
    session: any,
    payload: { message: string | { c?: string; t?: string; v?: unknown } },
): any {
    if (
        payload.message
        && typeof payload.message === 'object'
        && payload.message.t === 'plain'
    ) {
        return payload.message.v;
    }

    const encryptedMessage =
        typeof payload.message === 'string' ? payload.message : payload.message?.c;
    expect(typeof encryptedMessage).toBe('string');
    return decrypt(
        session.encryptionKey,
        session.encryptionVariant,
        decodeBase64(encryptedMessage as string),
    ) as any;
}

function getDecryptedOutboundMessages(
    session: any,
    socket: any = mockSocket,
): any[] {
    return getCommittedMessagePayloads(socket).map((payload) =>
        decryptOutboundMessagePayload(session, payload),
    );
}

function getLastDecryptedOutboundMessage(
    session: any,
    socket: any = mockSocket,
): any {
    const messages = getDecryptedOutboundMessages(session, socket);
    return messages.at(-1);
}

function encryptSessionValue(session: any, value: unknown): string {
    return encodeBase64(
        encrypt(session.encryptionKey, session.encryptionVariant, value),
    );
}

async function waitForNextTick(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0));
}

function buildServerSessionSnapshotResponse(params: {
    session: any;
    metadataVersion: number;
    metadata: string;
    active?: boolean;
}): {
    status: number;
    data: {
        session: Record<string, unknown>;
    };
} {
    return {
        status: 200,
        data: {
            session: createSessionRecordFixture({
                ...params.session,
                id: params.session.id,
                active: params.active ?? true,
                metadataVersion: params.metadataVersion,
                metadata: params.metadata,
            }),
        },
    };
}

function buildEncryptedSessionMessageUpdate(params: {
    session: any;
    updateId: string;
    seq: number;
    messageId: string;
    plaintext: unknown;
    localId?: string;
    createdAt?: number;
    sid?: string;
}): any {
    const session = params.session;
    const encrypted = encryptSessionValue(session, params.plaintext);

    return {
        id: params.updateId,
        seq: params.seq,
        createdAt: params.createdAt ?? Date.now(),
        body: {
            t: 'new-message',
            sid: params.sid ?? session.id,
            message: {
                id: params.messageId,
                seq: params.seq,
                ...(params.localId ? { localId: params.localId } : {}),
                content: { t: 'encrypted', c: encrypted },
            },
        },
    };
}

function emitEncryptedSessionMessageUpdate(
    socket: any,
    params: Parameters<typeof buildEncryptedSessionMessageUpdate>[0],
): void {
    const updateHandler = expectSocketHandler(socket, 'update');
    updateHandler(buildEncryptedSessionMessageUpdate(params) as any);
}

describe('ApiSessionClient connection handling', () => {
    let mockSession: any;
    let envScope: ReturnType<typeof createEnvKeyScope>;
    let originalArgv: string[];
    const createdClients: ApiSessionClient[] = [];
    const createClient = (token: string, session: any): ApiSessionClient => {
        const client = new ApiSessionClient(token, session);
        createdClients.push(client);
        return client;
    };
    const overrideSessionSupervisor = (client: ApiSessionClient, reportProbeResult: ReturnType<typeof vi.fn>): void => {
        Object.defineProperty(client, 'sessionConnectionSupervisor', {
            configurable: true,
            value: {
                stop: vi.fn(async () => {}),
                getState: () => ({
                    phase: 'online',
                    reason: null,
                    attempt: 0,
                    nextRetryAt: null,
                    lastConnectedAt: Date.now(),
                    lastDisconnectedAt: null,
                    lastErrorMessage: null,
                }),
                captureProbeReportScope: () => ({ generation: 1 }),
                reportProbeResult,
            },
        });
    };

    beforeEach(() => {
        envScope = createEnvKeyScope([
            'PIGGERCODE_TOOL_TRACE',
            'PIGGERCODE_TOOL_TRACE_FILE',
            'PIGGERCODE_FEATURE_EXECUTION_RUNS__ENABLED',
        ]);
        originalArgv = [...process.argv];
        vi.spyOn(console, 'log').mockImplementation(() => {});
        mockFetchSessionSystemRecordHttp.mockReset();
        mockUpsertSessionSystemRecordHttp.mockReset();

        replaceSocketPair();

        mockSession = createMockSession({
            metadata: {
                path: '/tmp',
                host: 'localhost',
                homeDir: '/home/user',
                happyHomeDir: '/home/user/.happy',
                happyLibDir: '/home/user/.happy/lib',
                happyToolsDir: '/home/user/.happy/tools',
            },
        });
    });

    afterEach(async () => {
        for (const client of createdClients.splice(0)) {
            if ((client as any).closed) {
                continue;
            }
            try {
                await client.close();
            } catch {
                // ignore
            }
        }

        process.argv = originalArgv;
        envScope.restore();
        __resetToolTraceForTests();
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('clears accountIdPromise on failure so later calls can retry', async () => {
        const axiosMod = await import('axios');
        const axios = axiosMod.default as any;

        const getSpy = vi
            .spyOn(axios, 'get')
            .mockRejectedValueOnce(new Error('temporary failure'))
            .mockResolvedValueOnce({ data: { id: 'acc-1' } });

        const client = createClient('token', mockSession);

        const first = await (client as any).getAccountId();
        expect(first).toBeNull();

        const second = await (client as any).getAccountId();
        expect(second).toBe('acc-1');

        expect(getSpy).toHaveBeenCalledTimes(2);
    });

    it('exposes last observed transcript seq for fork/resume heuristics', () => {
        const client = createClient('token', mockSession);
        expect(client.getLastObservedMessageSeq()).toBe(0);
    });

    it('keeps execution.run.send RPC registered even when execution.runs is disabled', async () => {
        envScope.patch({ PIGGERCODE_FEATURE_EXECUTION_RUNS__ENABLED: '0' });

        const client = createClient('token', mockSession);

        expect(client.rpcHandlerManager.hasHandler('execution.run.send')).toBe(true);

        const result = await client.rpcHandlerManager.invokeLocal('execution.run.send', {
            runId: 'run-1',
            message: 'hello',
        });
        expect(result).toMatchObject({ ok: false, errorCode: 'execution_run_not_allowed' });
    });

    it('sends plaintext session messages when session.encryptionMode is plain', async () => {
        connectSessionSocket();
        const client = createClient('fake-token', { ...mockSession, encryptionMode: 'plain' as const });

        client.sendUserTextMessage('hello');

        await flushClientQueue(client);

        expect(getLastCommittedMessagePayload(mockSocket)).toEqual(
            expect.objectContaining({
                sid: 'test-session-id',
                message: expect.objectContaining({ t: 'plain', v: expect.anything() }),
                localId: expect.any(String),
            }),
        );
    });

    it('normalizes outbound ACP tool-call names and inputs to V2 canonical keys', async () => {
        connectSessionSocket();
        const client = createClient('fake-token', mockSession);
        client.sendAgentMessage('codex', {
            type: 'tool-call',
            callId: 'call-1',
            name: 'execute',
            input: { command: ['bash', '-lc', 'echo hi'] },
            id: 'msg-1',
        });

        await flushClientQueue(client);

        const decrypted = getLastDecryptedOutboundMessage(mockSession);

        expect(decrypted.content.type).toBe('acp');
        expect(decrypted.content.provider).toBe('codex');
        expect(decrypted.content.data).toMatchObject({
            type: 'tool-call',
            name: 'Bash',
            input: expect.objectContaining({ command: 'echo hi' }),
        });
    });

    it('bounds unresolved ACP tool-call input caches so aborted calls cannot retain inputs forever', async () => {
        connectSessionSocket();
        const client = createClient('fake-token', mockSession);

        for (let index = 0; index < 1_050; index += 1) {
            client.sendAgentMessage('codex', {
                type: 'tool-call',
                callId: `call-${index}`,
                name: 'execute',
                input: { command: ['bash', '-lc', `echo ${index}`], retained: 'x'.repeat(512) },
                id: `msg-${index}`,
            });
        }

        await flushClientQueue(client);

        const toolInputs = (client as any).toolCallInputByProviderAndId as Map<string, unknown>;
        const toolNames = (client as any).toolCallCanonicalNameByProviderAndId as Map<string, unknown>;
        expect(toolInputs.size).toBeLessThanOrEqual(1_000);
        expect(toolNames.size).toBeLessThanOrEqual(1_000);
        expect(toolInputs.has('codex:call-0')).toBe(false);
        expect(toolNames.has('codex:call-0')).toBe(false);
        expect(toolInputs.has('codex:call-1049')).toBe(true);
        expect(toolNames.has('codex:call-1049')).toBe(true);
    });

    it('does not emit metadata-updated after close() when a snapshot sync resolves late', async () => {
        const snapshotSync = await import('./session/snapshotSync');

        let resolveFetch!: (value: any) => void;
        const fetchPromise = new Promise<any>((resolve) => {
            resolveFetch = resolve;
        });

        const fetchSpy = vi
            .spyOn(snapshotSync, 'fetchSessionSnapshotUpdateFromServer')
            .mockReturnValue(fetchPromise as any);

        try {
            const client = createClient('fake-token', mockSession);
            const onMetadataUpdated = vi.fn();
            client.on('metadata-updated', onMetadataUpdated);

            const syncPromise = (client as any).syncSessionSnapshotFromServer({ reason: 'connect' });
            await client.close();

            resolveFetch({
                metadata: {
                    metadata: { ...mockSession.metadata, path: '/tmp/late' },
                    metadataVersion: mockSession.metadataVersion + 1,
                },
                agentState: null,
            });

            await syncPromise;
            expect(onMetadataUpdated).not.toHaveBeenCalled();
            expect(client.getMetadataSnapshot()?.path).toBe('/tmp');
        } finally {
            fetchSpy.mockRestore();
        }
    });

    it.each([401, 403] as const)('reports session snapshot refresh auth status %i to the session supervisor', async (status) => {
        const axiosMod = await import('axios');
        const axios = axiosMod.default as any;
        const reportProbeResult = vi.fn();
        const client = createClient('fake-token', mockSession);
        overrideSessionSupervisor(client, reportProbeResult);
        vi.spyOn(axios, 'get').mockResolvedValueOnce({
            status,
            data: { error: 'not-authenticated' },
        });

        await (client as any).syncSessionSnapshotFromServer({ reason: 'connect' });

        expect(reportProbeResult).toHaveBeenCalledWith({
            status: 'auth_failed',
            statusCode: status,
            errorMessage: expect.any(String),
        } satisfies ReadinessProbeResult, { generation: 1 });
    });

    it('keeps retryable session snapshot refresh failures operation-local', async () => {
        const axiosMod = await import('axios');
        const axios = axiosMod.default as any;
        const reportProbeResult = vi.fn();
        const client = createClient('fake-token', mockSession);
        overrideSessionSupervisor(client, reportProbeResult);
        vi.spyOn(axios, 'get').mockResolvedValueOnce({
            status: 503,
            data: { error: 'busy' },
        });

        await (client as any).syncSessionSnapshotFromServer({ reason: 'connect' });

        expect(reportProbeResult).not.toHaveBeenCalled();
    });

    it('ensureMetadataSnapshot waits for a decrypted snapshot when starting with metadataVersion=-1', async () => {
        const snapshotSync = await import('./session/snapshotSync');

        mockSession.metadataVersion = -1;
        mockSession.agentStateVersion = -1;
        mockSession.metadata = { ...mockSession.metadata, path: '/tmp/local' };

        let resolveFetch!: (value: any) => void;
        const fetchPromise = new Promise<any>((resolve) => {
            resolveFetch = resolve;
        });

        const fetchSpy = vi
            .spyOn(snapshotSync, 'fetchSessionSnapshotUpdateFromServer')
            .mockReturnValue(fetchPromise as any);

        try {
            const client = createClient('fake-token', mockSession);

            let completed = false;
            const p = client.ensureMetadataSnapshot({ timeoutMs: 10_000 }).then((meta) => {
                completed = true;
                return meta;
            });

            await waitForNextTick();
            expect(completed).toBe(false);

            resolveFetch({
                metadata: {
                    metadata: { ...mockSession.metadata, path: '/tmp/remote' },
                    metadataVersion: 0,
                },
                agentState: null,
            });

            const meta = await p;
            expect(meta?.path).toBe('/tmp/remote');
            expect(client.getMetadataSnapshot()?.path).toBe('/tmp/remote');
        } finally {
            fetchSpy.mockRestore();
        }
    });

    it('backfills missing Read tool-call input details from permission-request toolCall.rawInput', async () => {
        connectSessionSocket();
        const client = createClient('fake-token', mockSession);

        client.sendAgentMessage('codex', {
            type: 'permission-request',
            permissionId: 'call-1',
            toolName: 'read',
            description: 'read',
            options: {
                toolCall: {
                    rawInput: { filepath: '/etc/hosts' },
                },
            },
        });

        client.sendAgentMessage('codex', {
            type: 'tool-call',
            callId: 'call-1',
            name: 'read',
            input: {
                locations: [],
                description: 'read',
                _acp: { kind: 'read', title: 'read', rawInput: {} },
            },
            id: 'msg-1',
        });

        await flushClientQueue(client);

        const decryptedToolCall = getDecryptedOutboundMessages(mockSession)
            .find((msg: any) => msg?.content?.type === 'acp' && msg?.content?.data?.type === 'tool-call');

        expect(decryptedToolCall).toBeTruthy();
        expect(decryptedToolCall.content.data).toMatchObject({
            type: 'tool-call',
            name: 'Read',
            input: expect.objectContaining({ file_path: '/etc/hosts' }),
        });
    });

    it('includes server-createdAt on observed user transcript messages', () => {
        const client = createClient('fake-token', mockSession);

        const received: any[] = [];
        client.on('user-message', (msg: any) => received.push(msg));

        const plaintext = {
            role: 'user',
            content: { type: 'text', text: 'hello' },
            meta: { source: 'ui', sentFrom: 'e2e', permissionMode: 'read-only' },
        };

        const update = buildEncryptedSessionMessageUpdate({
            session: mockSession,
            updateId: 'u-1',
            seq: 1,
            messageId: 'm-1',
            plaintext,
            createdAt: 1234,
        });

        (client as any).handleUpdate(update, { source: 'session-scoped' });

        expect(received.length).toBe(1);
        expect(received[0]).toMatchObject({
            role: 'user',
            content: { type: 'text', text: 'hello' },
            meta: { permissionMode: 'read-only' },
            createdAt: 1234,
        });
    });

    it('bounds received message ids used for socket dedupe', () => {
        const client = createClient('fake-token', mockSession);

        for (let index = 0; index < 1_050; index += 1) {
            emitEncryptedSessionMessageUpdate(mockSocket, {
                session: mockSession,
                updateId: `u-${index}`,
                seq: index + 1,
                messageId: `message-${index}`,
                plaintext: {
                    role: 'agent',
                    content: { type: 'text', text: `agent ${index}` },
                    meta: { source: 'cli' },
                },
            });
        }

        const receivedMessageIds = (client as any).receivedMessageIds as { has(value: string): boolean; size: number };
        expect(receivedMessageIds.size).toBeLessThanOrEqual(1_000);
        expect(receivedMessageIds.has('message-0')).toBe(false);
        expect(receivedMessageIds.has('message-1049')).toBe(true);
    });

    it('observes plaintext new-message updates without decrypting', () => {
        const client = createClient('fake-token', mockSession);

        const received: any[] = [];
        client.on('user-message', (msg: any) => received.push(msg));

        const plaintext = {
            role: 'user',
            content: { type: 'text', text: 'hello' },
            meta: { source: 'ui', sentFrom: 'e2e', permissionMode: 'read-only' },
        };

        const update = {
            id: 'u-1',
            seq: 0,
            createdAt: 1234,
            body: {
                t: 'new-message',
                sid: mockSession.id,
                message: {
                    id: 'm-1',
                    seq: 1,
                    content: { t: 'plain', v: plaintext },
                },
            },
        };

        (client as any).handleUpdate(update, { source: 'session-scoped' });

        expect(received.length).toBe(1);
        expect(received[0]).toMatchObject({
            role: 'user',
            content: { type: 'text', text: 'hello' },
            meta: { permissionMode: 'read-only' },
            createdAt: 1234,
        });
    });

    it('normalizes outbound ACP permission-request toolName to V2 canonical keys (supports TodoWrite)', async () => {
        connectSessionSocket();
        const client = createClient('fake-token', mockSession);

        client.sendAgentMessage('codex', {
            type: 'permission-request',
            permissionId: 'write_todos-1',
            toolName: 'write',
            description: 'write',
            options: {},
        });

        await flushClientQueue(client);

        const decrypted = getLastDecryptedOutboundMessage(mockSession);

        expect(decrypted.content.type).toBe('acp');
        expect(decrypted.content.data).toMatchObject({
            type: 'permission-request',
            toolName: 'TodoWrite',
        });
    });

    it('backfills missing permission-request input details from nested options.toolCall.content (Codex ACP)', async () => {
        connectSessionSocket();
        const client = createClient('fake-token', mockSession);

        client.sendAgentMessage('codex', {
            type: 'permission-request',
            permissionId: 'replace-1',
            toolName: 'edit',
            description: 'edit',
            options: {
                options: {
                    toolCall: {
                        kind: 'edit',
                        title: 'Editing /tmp/a.txt',
                        locations: [{ path: '/tmp/a.txt' }],
                        content: [{ path: 'a.txt', oldText: 'hello', newText: 'hi', type: 'diff' }],
                    },
                    input: {},
                },
            },
        });

        await flushClientQueue(client);

        const decrypted = getLastDecryptedOutboundMessage(mockSession);

        expect(decrypted.content.type).toBe('acp');
        expect(decrypted.content.provider).toBe('codex');
        expect(decrypted.content.data.type).toBe('permission-request');
        expect(decrypted.content.data.options).toMatchObject({
            options: {
                input: {
                    items: [{ path: 'a.txt', oldText: 'hello', newText: 'hi', type: 'diff' }],
                },
            },
        });
    });

    it('normalizes outbound ACP tool-result outputs using the canonical tool name for the callId', async () => {
        connectSessionSocket();
        const client = createClient('fake-token', mockSession);

        client.sendAgentMessage('codex', {
            type: 'tool-call',
            callId: 'call-1',
            name: 'execute',
            input: { command: ['bash', '-lc', 'echo hi'] },
            id: 'msg-1',
        });

        client.sendAgentMessage('codex', {
            type: 'tool-result',
            callId: 'call-1',
            output: 'TRACE_OK\n',
            id: 'msg-2',
        });

        await flushClientQueue(client);

        const messages = getDecryptedOutboundMessages(mockSession);
        expect(messages).toHaveLength(2);
        const decrypted = messages[1];

        expect(decrypted.content.type).toBe('acp');
        expect(decrypted.content.data).toMatchObject({
            type: 'tool-result',
            callId: 'call-1',
            output: expect.objectContaining({
                stdout: 'TRACE_OK\n',
                _happier: expect.objectContaining({ v: 2, canonicalToolName: 'Bash' }),
                _raw: expect.anything(),
            }),
        });
    });

    it('backfills empty TodoWrite tool-result outputs with the requested todos', async () => {
        connectSessionSocket();
        const client = createClient('fake-token', mockSession);

        client.sendAgentMessage('codex', {
            type: 'tool-call',
            callId: 'write_todos-1',
            name: 'write',
            input: { todos: [{ content: 'a', status: 'pending' }] },
            id: 'msg-1',
        });

        client.sendAgentMessage('codex', {
            type: 'tool-result',
            callId: 'write_todos-1',
            output: [],
            id: 'msg-2',
        });

        await flushClientQueue(client);

        const messages = getDecryptedOutboundMessages(mockSession);
        expect(messages).toHaveLength(2);
        const decrypted = messages[1];

        expect(decrypted.content.type).toBe('acp');
        expect(decrypted.content.provider).toBe('codex');
        expect(decrypted.content.data).toMatchObject({
            type: 'tool-result',
            callId: 'write_todos-1',
            output: expect.objectContaining({
                todos: [{ content: 'a', status: 'pending' }],
            }),
        });
    });

    it('normalizes outbound Codex MCP tool-call names to V2 canonical keys', async () => {
        connectSessionSocket();
        const client = createClient('fake-token', mockSession);
        client.sendCodexMessage({
            type: 'tool-call',
            callId: 'call-1',
            name: 'CodexBash',
            input: { command: ['bash', '-lc', 'echo hi'] },
            id: 'msg-1',
        });

        await flushClientQueue(client);

        const decrypted = getLastDecryptedOutboundMessage(mockSession);

        expect(decrypted.content.type).toBe('codex');
        expect(decrypted.content.data).toMatchObject({
            type: 'tool-call',
            name: 'Bash',
        });
    });

    it('normalizes outbound CodexPatch file-change arrays to canonical Patch changes maps', async () => {
        connectSessionSocket();
        const client = createClient('fake-token', mockSession);

        client.sendCodexMessage({
            type: 'tool-call',
            callId: 'patch-1',
            name: 'CodexPatch',
            input: {
                auto_approved: true,
                changes: [
                    {
                        path: '/tmp/probe/existing.txt',
                        kind: { type: 'update', move_path: null },
                        diff: [
                            '@@ -1,3 +1,4 @@',
                            ' Alpha',
                            '-Beta',
                            '+Beta-updated',
                            ' Gamma',
                            '+Delta',
                        ].join('\n'),
                    },
                ],
            },
            id: 'msg-1',
        });

        await flushClientQueue(client);

        const decrypted = getLastDecryptedOutboundMessage(mockSession);

        expect(decrypted.content.type).toBe('codex');
        expect(decrypted.content.data).toMatchObject({
            type: 'tool-call',
            name: 'Patch',
            input: expect.objectContaining({
                auto_approved: true,
                changes: {
                    '/tmp/probe/existing.txt': {
                        type: 'update',
                        modify: {
                            old_content: 'Alpha\nBeta\nGamma',
                            new_content: 'Alpha\nBeta-updated\nGamma\nDelta',
                        },
                    },
                },
                _happier: expect.objectContaining({
                    v: 2,
                    rawToolName: 'CodexPatch',
                    canonicalToolName: 'Patch',
                    protocol: 'codex',
                    provider: 'codex',
                }),
                _raw: expect.anything(),
            }),
        });
    });

    it('normalizes outbound Codex MCP tool-call-result outputs using the canonical tool name for the callId', async () => {
        connectSessionSocket();
        const client = createClient('fake-token', mockSession);

        client.sendCodexMessage({
            type: 'tool-call',
            callId: 'call-1',
            name: 'CodexBash',
            input: { command: ['bash', '-lc', 'echo hi'] },
            id: 'msg-1',
        });

        client.sendCodexMessage({
            type: 'tool-call-result',
            callId: 'call-1',
            output: { stdout: 'TRACE_OK\n', exit_code: 0 },
            id: 'msg-2',
        });

        await flushClientQueue(client);

        const messages = getDecryptedOutboundMessages(mockSession);
        expect(messages).toHaveLength(2);
        const decrypted = messages[1];

        expect(decrypted.content.type).toBe('codex');
        expect(decrypted.content.data).toMatchObject({
            type: 'tool-call-result',
            callId: 'call-1',
            output: expect.objectContaining({
                stdout: 'TRACE_OK\n',
                _happier: expect.objectContaining({ v: 2, canonicalToolName: 'Bash' }),
                _raw: expect.anything(),
            }),
        });
    });

    it('should handle socket connection failure gracefully', async () => {
        // Should not throw during client creation
        // Note: socket is created with autoConnect: false, so connection happens later
        expect(() => {
            createClient('fake-token', mockSession);
        }).not.toThrow();
    });

    it('registers the session-scoped RPC and update handlers on the supervised socket', () => {
        createClient('fake-token', mockSession);

        expect(mockSocket.on).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.REQUEST, expect.any(Function));
        expect(mockSocket.on).toHaveBeenCalledWith('update', expect.any(Function));
        expect(mockSocket.on).toHaveBeenCalledWith('session', expect.any(Function));
        expect(mockSocket.on).toHaveBeenCalledWith('connect_error', expect.any(Function));
        expect(mockSocket.on).toHaveBeenCalledWith('error', expect.any(Function));
    });

    it('fails closed when the server rejects a provider-starting RPC registration as upgrade-required', () => {
        const client = createClient('fake-token', mockSession);
        const reportProbeResult = vi.fn();
        overrideSessionSupervisor(client, reportProbeResult);

        mockSocket.trigger(SOCKET_RPC_EVENTS.ERROR, {
            type: 'register',
            error: 'client-upgrade-required',
            requirement: {
                v: 1,
                clientKind: 'session-runner',
                minimumAppVersion: '0.3.0',
                updateUrl: null,
            },
        });

        expect(reportProbeResult).toHaveBeenCalledWith({
            status: 'auth_failed',
            statusCode: 426,
            errorMessage: 'This PiggerCode session runner must be upgraded before it can sync sessions.',
        }, { generation: 1 });
    });

    it('close tears down the supervised session socket and closes the user-scoped socket', async () => {
        const client = createClient('fake-token', mockSession);

        await client.close();

        expect(mockSocket.disconnect).toHaveBeenCalledTimes(1);
        expect(mockSocket.removeAllListeners).toHaveBeenCalledTimes(1);
        expect(mockUserSocket.close).toHaveBeenCalledTimes(1);
    });

    it.each([
        { status: 'retryable', sessionId: 'current', reason: 'internal' },
        { status: 'rejected', sessionId: 'current', reason: 'superseded' },
    ])('rejects a non-terminal runtime Activity close acknowledgement: $status/$reason', async (ack) => {
        const sessionSocket = createConfiguredSocket({
            connected: true,
            emitWithAckResult: {
                ...ack,
                sessionId: ack.sessionId === 'current' ? mockSession.id : ack.sessionId,
            },
        });
        replaceSocketPair({ sessionSocket });
        const client = createClient('fake-token', mockSession);

        await expect((client as any).closeRegisteredRuntimeActivityPublisher()).rejects.toThrow(
            /runtime activity clean-close/i,
        );
        sessionSocket.connected = false;
    });

    it.each(['closed', 'already_inactive'] as const)(
        'accepts the terminal runtime Activity close acknowledgement: %s',
        async (status) => {
            const sessionSocket = createConfiguredSocket({
                connected: true,
                emitWithAckResult: { status, sessionId: mockSession.id },
            });
            replaceSocketPair({ sessionSocket });
            const client = createClient('fake-token', mockSession);

            await expect((client as any).closeRegisteredRuntimeActivityPublisher()).resolves.toBeUndefined();
            sessionSocket.connected = false;
        },
    );

    it('accepts ACK loss only when an authoritative session read confirms inactivity', async () => {
        const ackTimeout = Object.assign(new Error('ack lost'), { code: 'socket_ack_timeout' });
        const sessionSocket = createConfiguredSocket({
            connected: true,
            emitWithAck: async () => {
                throw ackTimeout;
            },
        });
        replaceSocketPair({ sessionSocket });
        const axiosMod = await import('axios');
        const axios = axiosMod.default as any;
        vi.spyOn(axios, 'get').mockResolvedValue(buildServerSessionSnapshotResponse({
            session: mockSession,
            metadataVersion: mockSession.metadataVersion ?? 0,
            metadata: encryptSessionValue(mockSession, mockSession.metadata),
            active: false,
        }));
        const client = createClient('fake-token', mockSession);

        await expect((client as any).closeRegisteredRuntimeActivityPublisher()).resolves.toBeUndefined();
        sessionSocket.connected = false;
    });

    it('rejects ACK loss when the authoritative session read still reports active', async () => {
        const ackTimeout = Object.assign(new Error('ack lost'), { code: 'socket_ack_timeout' });
        const sessionSocket = createConfiguredSocket({
            connected: true,
            emitWithAck: async () => {
                throw ackTimeout;
            },
        });
        replaceSocketPair({ sessionSocket });
        const axiosMod = await import('axios');
        const axios = axiosMod.default as any;
        vi.spyOn(axios, 'get').mockResolvedValue(buildServerSessionSnapshotResponse({
            session: mockSession,
            metadataVersion: mockSession.metadataVersion ?? 0,
            metadata: encryptSessionValue(mockSession, mockSession.metadata),
            active: true,
        }));
        const client = createClient('fake-token', mockSession);

        await expect((client as any).closeRegisteredRuntimeActivityPublisher()).rejects.toThrow('ack lost');
        sessionSocket.connected = false;
    });

    it('sends keepAlive(thinking=true) as a non-volatile emit so UIs that connect mid-turn still receive it', () => {
        connectSessionSocket();
        mockSocket.volatile = { emit: vi.fn() };

        const client = createClient('fake-token', mockSession);
        client.keepAlive(true, 'remote');

        expect(getSocketEventCalls(mockSocket, 'session-alive')).toEqual([
            [
                'session-alive',
                expect.objectContaining({ sid: mockSession.id, thinking: true, mode: 'remote' }),
            ],
        ]);
        expect(getSocketVolatileEventCalls(mockSocket, 'session-alive')).toHaveLength(0);
    });

    it('sends keepAlive(thinking=false) via volatile emit to avoid backpressure', () => {
        connectSessionSocket();
        mockSocket.volatile = { emit: vi.fn() };

        const client = createClient('fake-token', mockSession);
        client.keepAlive(false, 'remote');

        expect(getSocketVolatileEventCalls(mockSocket, 'session-alive')).toEqual([
            [
                'session-alive',
                expect.objectContaining({ sid: mockSession.id, thinking: false, mode: 'remote' }),
            ],
        ]);
    });

    it('replays the latest keepAlive state as non-volatile presence after reconnect', async () => {
        replaceSocketPair({ sessionSocket: createConfiguredSocket({ connected: false }) });
        const client = createClient('fake-token', mockSession);
        await new Promise((resolve) => setImmediate(resolve));
        mockSocket.emit.mockClear();
        mockSocket.volatile.emit.mockClear();

        client.keepAlive(true, 'remote');
        client.keepAlive(false, 'remote');

        expect(getSocketEventCalls(mockSocket, 'session-alive')).toHaveLength(0);
        expect(getSocketVolatileEventCalls(mockSocket, 'session-alive')).toHaveLength(0);

        mockSocket.connected = true;
        await (client as any).sessionConnectionSupervisor.start();

        expect(getSocketEventCalls(mockSocket, 'session-alive')).toEqual([
            [
                'session-alive',
                expect.objectContaining({ sid: mockSession.id, thinking: false, mode: 'remote' }),
            ],
        ]);
        expect(getSocketVolatileEventCalls(mockSocket, 'session-alive')).toHaveLength(0);
    });

		    it('attaches server localId onto observed decrypted user messages', async () => {
		        const client = createClient('fake-token', mockSession);

	        const onUserMessage = vi.fn();
	        client.on('user-message', onUserMessage);

        emitEncryptedSessionMessageUpdate(mockSocket, {
            session: mockSession,
            updateId: 'update-1',
            seq: 1,
            messageId: 'msg-1',
            localId: 'local-1',
            plaintext: {
                role: 'user',
                content: { type: 'text', text: 'hello' },
                meta: { sentFrom: 'web' },
            },
        });

		        expect(onUserMessage).toHaveBeenCalledWith(
		            expect.objectContaining({
		                content: expect.objectContaining({ text: 'hello' }),
		                localId: 'local-1',
		            }),
		        );
		    });

        it('observes UI user messages from user-scoped updates without materializing provider input', async () => {
            const client = createClient('fake-token', mockSession);

            const onUserMessage = vi.fn();
            client.on('user-message', onUserMessage);

            emitEncryptedSessionMessageUpdate(mockUserSocket, {
                session: mockSession,
                updateId: 'update-ui-1',
                seq: 1,
                messageId: 'msg-ui-1',
                localId: 'local-ui-1',
                plaintext: {
                    role: 'user',
                    content: { type: 'text', text: 'hello from ui' },
                    localId: 'local-ui-1',
                    meta: { source: 'ui', sentFrom: 'e2e' },
                },
            });

            expect(onUserMessage).toHaveBeenCalledWith(
                expect.objectContaining({
                    content: expect.objectContaining({ text: 'hello from ui' }),
                    localId: 'local-ui-1',
                }),
            );
        });

        it('does not emit user-message events when committing outbound CLI user messages (ACK is not a prompt)', async () => {
            const sessionSocket = createConfiguredSocket({
                connected: true,
                emitWithAckResult: {
                    ok: true,
                    id: 'msg-1',
                    seq: 1,
                    localId: 'local-1',
                },
            });
            const userSocket = createConfiguredSocket({ connected: false });
            replaceSocketPair({ sessionSocket, userSocket });

            const client = createClient('fake-token', mockSession);

            const onUserMessageEvent = vi.fn();
            client.on('user-message', onUserMessageEvent);

            await client.sendUserTextMessageCommitted('hello', { localId: 'local-1' });

            expect(onUserMessageEvent).not.toHaveBeenCalled();
        });

        it('observes CLI-sent user messages from another client', async () => {
            const client = createClient('fake-token', mockSession);

            const onUserMessage = vi.fn();
            client.on('user-message', onUserMessage);

            emitEncryptedSessionMessageUpdate(mockSocket, {
                session: mockSession,
                updateId: 'update-2',
                seq: 2,
                messageId: 'msg-2',
                localId: 'local-2',
                plaintext: {
                    role: 'user',
                    content: { type: 'text', text: 'hello from cli' },
                    meta: { sentFrom: 'cli' },
                },
            });

            expect(onUserMessage).toHaveBeenCalledWith(
                expect.objectContaining({
                    content: expect.objectContaining({ text: 'hello from cli' }),
                    localId: 'local-2',
                }),
            );
        });

    it('updateMetadata syncs an unknown snapshot without republishing unchanged metadata', async () => {
                const serverMetadata = {
                    ...mockSession.metadata,
                    tools: ['tool-1'],
                };
                const encryptedServerMetadata = encryptSessionValue(
                    mockSession,
                    serverMetadata,
                );

                const sessionSocket = createConfiguredSocket({
                    connected: true,
                    emitWithAck: (event, payload) => event === 'update-metadata'
                        ? {
                            result: 'success',
                            version: 6,
                            metadata: encryptedServerMetadata,
                        }
                        : resolveApiSessionSocketDefaultAck(event, payload),
                });
                const userSocket = createConfiguredSocket({ connected: false });

                replaceSocketPair({ sessionSocket, userSocket });

                const axiosMod = await import('axios');
                const axios = axiosMod.default as any;
                vi.spyOn(axios, 'get').mockResolvedValue(
                    buildServerSessionSnapshotResponse({
                        session: mockSession,
                        metadataVersion: 5,
                        metadata: encryptedServerMetadata,
                    }),
                );

                const client = createClient('fake-token', {
                    ...mockSession,
                    metadataVersion: -1,
                    metadata: {
                        ...mockSession.metadata,
                        tools: [],
                    },
                });

                await client.updateMetadata((metadata) => {
                    return metadata;
                });

                expect(client.getMetadataSnapshot()).toEqual(serverMetadata);
                expect(sessionSocket.emitWithAck.mock.calls.filter(([event]: readonly unknown[]) => event === 'update-metadata')).toEqual([]);
    });

});
