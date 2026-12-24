import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createExpoRouterMock, createModalModuleMock, renderHook, standardCleanup } from '@/dev/testkit';
import { clearTempData, peekTempData } from '@/utils/sessions/tempDataStore';

const boundary = vi.hoisted(() => ({
    settings: {} as Record<string, unknown>,
    profiles: [] as unknown[],
}));
const router = createExpoRouterMock();
const modal = createModalModuleMock();

vi.mock('expo-router', () => router.module);
vi.mock('@/modal', () => modal.module);
vi.mock('@/sync/domains/server/serverProfiles', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/domains/server/serverProfiles')>(),
    listServerProfiles: () => boundary.profiles,
}));
vi.mock('@/sync/domains/server/serverRuntime', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/domains/server/serverRuntime')>(),
    getActiveServerSnapshot: () => ({ serverId: 's1', serverUrl: 'https://one.example.test', generation: 1 }),
}));
vi.mock('@/sync/domains/state/storage', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/domains/state/storage')>(),
    useSettings: () => boundary.settings,
}));

const { useProjectMapNewSession } = await import('./useProjectMapNewSession');

const target = { serverId: 's2', machineId: 'm1', folder: '/w/app' };

const opened = () => {
    const [route] = router.spies.push.mock.calls.at(-1) as unknown as [{ pathname: string; params: Record<string, string> }];
    return { ...route, prepared: peekTempData(route.params.dataId!) };
};

describe('useProjectMapNewSession', () => {
    beforeEach(() => {
        standardCleanup();
        clearTempData();
        router.spies.push.mockClear();
        modal.spies.alert.mockClear();
        boundary.profiles = [
            { id: 's1', name: '甲机房', serverUrl: 'https://one.example.test', lastUsedAt: 2 },
            { id: 's2', name: '乙机房', serverUrl: 'https://two.example.test', lastUsedAt: 1 },
        ];
        boundary.settings = {
            serverSelectionGroups: [{ id: 'both', name: '都要', serverIds: ['s1', 's2'], presentation: 'grouped' }],
            serverSelectionActiveTargetKind: 'group',
            serverSelectionActiveTargetId: 'both',
        };
    });

    it('opens in the project’s own folder, computer and server, though another server is the active one', async () => {
        const hook = await renderHook(() => useProjectMapNewSession(target));
        expect(hook.getCurrent()('做这个')).toBe(true);
        expect(opened()).toMatchObject({
            pathname: '/new',
            params: { machineId: 'm1', directory: '/w/app', spawnServerId: 's2' },
            prepared: { prompt: '做这个', machineId: 'm1', directory: '/w/app', replacePersistedDraftSelections: true },
        });
        expect(opened().params.draftId).toBeTruthy();
    });

    it('stops and names the server when that server cannot start sessions now', async () => {
        boundary.settings = { serverSelectionGroups: [], serverSelectionActiveTargetKind: 'server', serverSelectionActiveTargetId: 's1' };
        const hook = await renderHook(() => useProjectMapNewSession(target));
        expect(hook.getCurrent()('做这个')).toBe(false);
        expect(router.spies.push).not.toHaveBeenCalled();
        expect(modal.spies.alert).toHaveBeenCalledWith(expect.stringContaining('乙机房'), expect.any(String));
    });
});
