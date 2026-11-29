import { describe, expect, it } from 'vitest';

import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';

import { buildTerminalReopenOptions } from './nativeTerminalSessions';

describe('buildTerminalReopenOptions', () => {
    it('reopens the conversation the session has, as a terminal', () => {
        const base = createSessionFixture();
        const codex = createSessionFixture({ metadata: { ...base.metadata!, flavor: 'codex', codexSessionId: 'thread-1' } });
        expect(buildTerminalReopenOptions({
            sessionId: 'session-1',
            session: codex,
            machineId: 'machine-1',
            directory: '/project',
            serverId: 'server-a',
        })).toEqual({
            sessionId: 'session-1',
            machineId: 'machine-1',
            directory: '/project',
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            resume: 'thread-1',
            serverId: 'server-a',
        });

        const fresh = createSessionFixture({ metadata: { ...base.metadata!, flavor: 'claude' } });
        expect(buildTerminalReopenOptions({
            sessionId: 'session-1',
            session: fresh,
            machineId: 'machine-1',
            directory: '/project',
            serverId: null,
        })).toEqual({
            sessionId: 'session-1',
            machineId: 'machine-1',
            directory: '/project',
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        });
    });

    it('forwards saved account assignments and connected service bindings when reopening a stopped session', () => {
        const base = createSessionFixture();
        const agySession = createSessionFixture({
            metadata: {
                ...base.metadata!,
                flavor: 'agy',
                agyAccountAssignmentV1: { v: 1, mode: 'account', accountId: 'b', assignedAtMs: 1234 },
            } as any,
        });
        expect(buildTerminalReopenOptions({
            sessionId: 'session-agy',
            session: agySession,
            machineId: 'machine-1',
            directory: '/project',
            serverId: 'server-a',
        })).toEqual({
            sessionId: 'session-agy',
            machineId: 'machine-1',
            directory: '/project',
            backendTarget: { kind: 'builtInAgent', agentId: 'agy' },
            serverId: 'server-a',
            agyAccountAssignmentV1: { v: 1, mode: 'account', accountId: 'b', assignedAtMs: 1234 },
        });

        const codexSession = createSessionFixture({
            metadata: {
                ...base.metadata!,
                flavor: 'codex',
                codexSessionId: 'thread-2',
                terminalAccountAssignmentV1: {
                    v: 1,
                    mode: 'profile',
                    serviceId: 'openai-codex',
                    profileId: 'work',
                    assignedAtMs: 5678,
                },
                connectedServices: {
                    v: 1,
                    bindingsByServiceId: {
                        'openai-codex': {
                            source: 'connected',
                            selection: 'profile',
                            profileId: 'work',
                        },
                    },
                },
                connectedServicesUpdatedAt: 9999,
            } as any,
        });
        expect(buildTerminalReopenOptions({
            sessionId: 'session-codex',
            session: codexSession,
            machineId: 'machine-1',
            directory: '/project',
            serverId: null,
        })).toEqual({
            sessionId: 'session-codex',
            machineId: 'machine-1',
            directory: '/project',
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            resume: 'thread-2',
            terminalAccountAssignmentV1: {
                v: 1,
                mode: 'profile',
                serviceId: 'openai-codex',
                profileId: 'work',
                assignedAtMs: 5678,
            },
            connectedServices: {
                v: 1,
                bindingsByServiceId: {
                    'openai-codex': {
                        source: 'connected',
                        selection: 'profile',
                        profileId: 'work',
                    },
                },
            },
            connectedServicesUpdatedAt: 9999,
        });
    });
});
