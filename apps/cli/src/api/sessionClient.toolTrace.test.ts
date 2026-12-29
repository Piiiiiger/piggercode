import { describe, it, expect, vi, beforeEach } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';

import { ApiSessionClient } from './session/sessionClient';
import { createMockSession } from '@/testkit/backends/sessionFixtures';
import { bindApiSessionSocketPairMock, createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { withToolTraceFile } from '@/testkit/logger/toolTraceFile';

const { mockIo } = vi.hoisted(() => ({
    mockIo: vi.fn(),
}));

vi.mock('socket.io-client', () => ({
    io: mockIo,
}));

describe('ApiSessionClient tool tracing', () => {
    let sessionSocket: any;
    let userSocket: any;
    let mockSession: any;

    beforeEach(() => {
        sessionSocket = createApiSessionSocketStub();
        userSocket = createApiSessionSocketStub();
        mockSession = createMockSession();

        bindApiSessionSocketPairMock(mockIo, {
            sessionSocket,
            userSocket,
            fallbackSocket: sessionSocket,
        });
    });

    it('records ACP task_complete events to tool trace when tracing is enabled', async () => {
        await withToolTraceFile('happy-acp-task-complete-', async (filePath) => {
            const client = new ApiSessionClient('fake-token', mockSession);
            client.sendAgentMessage('codex', { type: 'task_complete', id: 'tc_1' });

            const lines = readFileSync(filePath, 'utf8')
                .trim()
                .split('\n')
                .filter(Boolean);
            expect(lines).toHaveLength(1);
            const evt = JSON.parse(lines[0] as string) as any;
            expect(evt).toMatchObject({
                v: 1,
                direction: 'outbound',
                sessionId: mockSession.id,
                protocol: 'acp',
                provider: 'codex',
                kind: 'task_complete',
                payload: { type: 'task_complete' },
            });
        });
    });

    it('records outbound ACP tool messages when tool tracing is enabled', async () => {
        await withToolTraceFile('happy-tool-trace-sessionClient-', async (filePath) => {
            const client = new ApiSessionClient('fake-token', mockSession);
            client.sendAgentMessage('codex', {
                type: 'tool-call',
                callId: 'call-1',
                name: 'read',
                input: { filePath: '/etc/hosts' },
                id: 'msg-1',
            });

            const raw = readFileSync(filePath, 'utf8');
            const lines = raw.trim().split('\n');
            expect(lines).toHaveLength(1);
            expect(JSON.parse(lines[0] as string)).toMatchObject({
                v: 1,
                direction: 'outbound',
                sessionId: 'test-session-id',
                protocol: 'acp',
                provider: 'codex',
                kind: 'tool-call',
            });
        });
    });

    it('sets isError on outbound ACP tool-result messages when output looks like an error', async () => {
        await withToolTraceFile('happy-tool-trace-sessionClient-', async (filePath) => {
            const client = new ApiSessionClient('fake-token', mockSession);
            client.sendAgentMessage('codex', {
                type: 'tool-result',
                callId: 'call-1',
                output: { error: 'Tool call failed', status: 'failed' },
                id: 'msg-1',
            });

            const raw = readFileSync(filePath, 'utf8');
            const lines = raw.trim().split('\n');
            expect(lines).toHaveLength(1);
            expect(JSON.parse(lines[0] as string)).toMatchObject({
                protocol: 'acp',
                provider: 'codex',
                kind: 'tool-result',
                payload: expect.objectContaining({
                    type: 'tool-result',
                    isError: true,
                }),
            });
        });
    });

    it('does not record outbound ACP non-tool messages when tool tracing is enabled', async () => {
        await withToolTraceFile('happy-tool-trace-sessionClient-', async (filePath) => {
            const client = new ApiSessionClient('fake-token', mockSession);
            client.sendAgentMessage('codex', {
                type: 'message',
                message: 'hello',
            });

            expect(existsSync(filePath)).toBe(false);
        });
    });

});
