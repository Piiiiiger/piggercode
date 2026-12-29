import { describe, expect, it } from 'vitest';

import type { Machine } from '@/sync/domains/state/storageTypes';
import {
    resolveSessionMachineRpcTarget,
} from '@/sync/domains/session/resolveSessionReachableMachineId';

function makeMachine(input: Readonly<{
    id: string;
    active: boolean;
    activeAt?: number;
    host?: string | null;
}>): Machine {
    return {
        id: input.id,
        seq: 1,
        createdAt: 1,
        updatedAt: 1,
        active: input.active,
        activeAt: input.activeAt ?? 0,
        revokedAt: null,
        metadata: input.host
            ? {
                host: input.host,
                platform: 'darwin',
                happyCliVersion: '0.0.0-test',
                happyHomeDir: '/tmp/.piggercode',
                homeDir: '/tmp',
            }
            : null,
        metadataVersion: 1,
        daemonState: null,
        daemonStateVersion: 1,
    };
}

describe('resolveSessionMachineRpcTarget', () => {
    it('does not resolve a live RPC target when machine state is unavailable', () => {
        const target = resolveSessionMachineRpcTarget({
            sessionId: 's-current',
            sessionMachineId: 'm-historical',
            sessionPath: '/workspace/repo',
            projectMachineId: null,
            projectPath: null,
            machines: [],
        });

        expect(target).toBeNull();
    });

    it('does not infer a target from peer sessions sharing the same path', () => {
        const machines = [
            makeMachine({ id: 'm-primary', active: true, activeAt: 200, host: 'mbp.local' }),
            makeMachine({ id: 'm-other', active: true, activeAt: 100, host: 'other.local' }),
        ];

        const target = resolveSessionMachineRpcTarget({
            sessionId: 's-current',
            sessionMachineId: null,
            sessionPath: '~/repo',
            projectMachineId: null,
            projectPath: null,
            machines,
        });

        expect(target).toBeNull();
    });

    it('does not fall back to the only active machine when no stable id is available', () => {
        const machines = [
            makeMachine({ id: 'm-active', active: true, activeAt: 10, host: 'mbp.local' }),
            makeMachine({ id: 'm-offline', active: false, activeAt: 1, host: 'old.local' }),
        ];

        const target = resolveSessionMachineRpcTarget({
            sessionId: 's-current',
            sessionMachineId: null,
            sessionPath: '/workspace/repo',
            projectMachineId: null,
            projectPath: null,
            machines,
        });

        expect(target).toBeNull();
    });
});
