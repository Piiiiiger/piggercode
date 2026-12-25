import { describe, expect, it } from 'vitest';

import type { Metadata } from '@/api/types';

import { mergeSessionMetadataForAttach } from './mergeSessionMetadataForAttach';

const metadata = (fields: Record<string, unknown>): Metadata => fields as unknown as Metadata;
const merge = (
    current: Record<string, unknown>,
    next: Record<string, unknown>,
    options: Partial<Omit<Parameters<typeof mergeSessionMetadataForAttach>[0], 'current' | 'next'>> = {},
): Record<string, unknown> => mergeSessionMetadataForAttach({
    current: metadata(current), next: metadata(next), nowMs: 50, ...options,
}) as unknown as Record<string, unknown>;

describe('the metadata of a session that a new process reopens', () => {
    it('describes the process and says that the session runs', () => {
        expect(merge(
            { lifecycleState: 'archived', lifecycleStateSince: 1, claudeSessionId: 'conversation', hostPid: 1 },
            { hostPid: 2, terminal: { mode: 'tmux' } },
        )).toEqual({
            lifecycleState: 'running', lifecycleStateSince: 50, claudeSessionId: 'conversation', hostPid: 2, terminal: { mode: 'tmux' },
        });
    });

    it('stays where the session lives, unless the session has moved to this machine', () => {
        const home = { path: '/workspace/source', host: 'source', homeDir: '/home/source', machineId: 'machine-source' };
        const here = { path: '/workspace/target', host: 'target', homeDir: '/home/target', machineId: 'machine-target' };

        expect(merge(home, here)).toMatchObject(home);
        expect(merge({ ...home, path: null }, here)).toMatchObject({ ...home, path: here.path });
        expect(merge(home, here, { attachMetadataIdentityPolicy: 'replace_with_runtime_identity' })).toMatchObject(here);
    });

    it('drops what no longer describes the session', () => {
        const workspace = { workspaceId: 'w', workspaceLocationId: 'l', workspaceCheckoutId: 'c' };

        expect(merge(
            { ...workspace, agentRuntimeDescriptorV1: { v: 1 }, mcpSelectionRestartRequiredV1: { v: 1 } },
            workspace,
            { metadataKeysToUnsetOnAttach: ['agentRuntimeDescriptorV1'] },
        )).toEqual({ lifecycleState: 'running', lifecycleStateSince: 50 });
    });

    it('keeps what was chosen for the session, whatever the process says', () => {
        const chosen = {
            permissionMode: 'safe-yolo',
            permissionModeUpdatedAt: 10,
            sessionModeOverrideV1: { v: 1, updatedAt: 11, modeId: 'plan' },
            acpSessionModeOverrideV1: { v: 1, updatedAt: 11, modeId: 'plan' },
            modelOverrideV1: { v: 1, updatedAt: 12, modelId: 'model-of-the-session' },
            mcpSelectionV1: { v: 1, managedServersEnabled: false, forceIncludeServerIds: ['a'], forceExcludeServerIds: ['b'] },
        };
        const said = {
            permissionMode: 'default',
            permissionModeUpdatedAt: 100,
            sessionModeOverrideV1: { v: 1, updatedAt: 100, modeId: 'build' },
            modelOverrideV1: { v: 1, updatedAt: 100, modelId: 'model-of-the-process' },
            mcpSelectionV1: { v: 1, managedServersEnabled: true, forceIncludeServerIds: [], forceExcludeServerIds: [] },
        };

        expect(merge(chosen, said)).toMatchObject(chosen);
        expect(merge({}, said)).toEqual({ lifecycleState: 'running', lifecycleStateSince: 50 });
    });

    it('does not make up when a permission mode was chosen', () => {
        expect(merge({ permissionMode: 'safe-yolo' }, { permissionModeUpdatedAt: 100 }))
            .toEqual({ permissionMode: 'safe-yolo', lifecycleState: 'running', lifecycleStateSince: 50 });
    });

    it('reads the agent mode of an older session and writes it under both names', () => {
        const mode = { v: 1, updatedAt: 11, modeId: 'plan' };

        expect(merge({ acpSessionModeOverrideV1: mode }, {})).toMatchObject({ sessionModeOverrideV1: mode, acpSessionModeOverrideV1: mode });
    });

    it('keeps an explicit clear of the model', () => {
        // Erased, a selection that some device still holds would become the newest opinion again.
        expect(merge(
            { modelOverrideV1: { v: 1, updatedAt: 2000, modelId: null } },
            { modelOverrideV1: { v: 1, updatedAt: 123, modelId: 'model-of-the-process' } },
        ).modelOverrideV1).toEqual({ v: 1, updatedAt: 2000, modelId: null });
    });

    it('takes the newer of two account assignments', () => {
        const older = { v: 1, mode: 'auto', assignedAtMs: 1 };
        const newer = { v: 1, mode: 'profile', serviceId: 'openai-codex', profileId: 'team', assignedAtMs: 2 };

        expect(merge({ terminalAccountAssignmentV1: older }, { terminalAccountAssignmentV1: newer }).terminalAccountAssignmentV1).toEqual(newer);
        expect(merge({ terminalAccountAssignmentV1: newer }, { terminalAccountAssignmentV1: older }).terminalAccountAssignmentV1).toEqual(newer);
        expect(merge({}, { terminalAccountAssignmentV1: older }).terminalAccountAssignmentV1).toEqual(older);
        expect(merge({ agyAccountAssignmentV1: older }, { agyAccountAssignmentV1: { ...older, assignedAtMs: 3 } }).agyAccountAssignmentV1)
            .toEqual({ ...older, assignedAtMs: 3 });
    });

    it('records the account the process starts on, unless the session has a newer choice', () => {
        const account = (profileId: string) => ({
            v: 1, bindingsByServiceId: { 'openai-codex': { source: 'connected', selection: 'profile', profileId } },
        });
        const started = { connectedServices: account('started'), connectedServicesUpdatedAt: 5 };

        expect(merge({}, started)).toMatchObject(started);
        expect(merge({ connectedServices: account('older'), connectedServicesUpdatedAt: 4 }, started)).toMatchObject(started);
        expect(merge({ connectedServices: account('newer'), connectedServicesUpdatedAt: 6 }, started))
            .toMatchObject({ connectedServices: account('newer'), connectedServicesUpdatedAt: 6 });
    });
});
