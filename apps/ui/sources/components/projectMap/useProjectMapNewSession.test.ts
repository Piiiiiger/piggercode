import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RPC_METHODS } from '@piggercode/protocol/rpc';

import { createExpoRouterMock, createModalModuleMock, renderHook, standardCleanup } from '@/dev/testkit';
import { clearTempData, peekTempData } from '@/utils/sessions/tempDataStore';

import { createProjectMapTestMachine } from './projectMapTestHelpers';

const boundary = vi.hoisted(() => ({
    rpc: null as null | ((request: unknown) => Promise<unknown>),
    settings: {} as Record<string, unknown>,
    profiles: [] as unknown[],
    confirm: true,
}));
const router = createExpoRouterMock();
const modal = createModalModuleMock({ spies: { confirm: async () => boundary.confirm } });

vi.mock('expo-router', () => router.module);
vi.mock('@/modal', () => modal.module);
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: (request: unknown) => boundary.rpc!(request),
}));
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
const IGNORE = '/w/app/.piggercode/.gitignore';
let computer: ReturnType<typeof createProjectMapTestMachine>;

function use(initial: Parameters<typeof createProjectMapTestMachine>[0]) {
    computer = createProjectMapTestMachine(initial);
    boundary.rpc = computer.rpc as never;
}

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
        modal.spies.confirm.mockClear();
        boundary.confirm = true;
        boundary.profiles = [
            { id: 's1', name: '甲机房', serverUrl: 'https://one.example.test', lastUsedAt: 2 },
            { id: 's2', name: '乙机房', serverUrl: 'https://two.example.test', lastUsedAt: 1 },
        ];
        boundary.settings = {
            serverSelectionGroups: [{ id: 'both', name: '都要', serverIds: ['s1', 's2'], presentation: 'grouped' }],
            serverSelectionActiveTargetKind: 'group',
            serverSelectionActiveTargetId: 'both',
        };
        use({ folders: ['/w/app'] });
    });

    it('opens in the project’s own folder, computer and server, though another server is the active one', async () => {
        const hook = await renderHook(() => useProjectMapNewSession(target));
        expect(hook.getCurrent().open('做这个')).toBe(true);
        expect(opened()).toMatchObject({
            pathname: '/new',
            params: { machineId: 'm1', directory: '/w/app', spawnServerId: 's2' },
            prepared: { prompt: '做这个', machineId: 'm1', directory: '/w/app', replacePersistedDraftSelections: true },
        });
        expect(opened().params.draftId).toBeTruthy();
    });

    it('stops, names the server and touches nothing when that server cannot start sessions now', async () => {
        boundary.settings = { serverSelectionGroups: [], serverSelectionActiveTargetKind: 'server', serverSelectionActiveTargetId: 's1' };
        const hook = await renderHook(() => useProjectMapNewSession(target));
        expect(hook.getCurrent().open('做这个')).toBe(false);
        expect(await hook.getCurrent().generate()).toBe(false);
        expect(router.spies.push).not.toHaveBeenCalled();
        expect(modal.spies.alert).toHaveBeenCalledTimes(2);
        expect(computer.calls).toEqual([]);
    });

    it('keeps the map out of Git before it asks an agent to write it', async () => {
        const hook = await renderHook(() => useProjectMapNewSession(target));
        expect(await hook.getCurrent().generate()).toBe(true);
        expect(computer.readText(IGNORE)).toBe('project-map.md\n.gitignore\n');
        expect(computer.writes()).toEqual([IGNORE]);
        expect(modal.spies.confirm).not.toHaveBeenCalled();
        expect(opened().prepared).toMatchObject({ prompt: expect.stringContaining('/w/app/.piggercode/project-map.md') });
    });

    it('asks first when there were ignore rules of the user’s own', async () => {
        use({ files: { [IGNORE]: '*.log\n' } });
        boundary.confirm = false;
        const hook = await renderHook(() => useProjectMapNewSession(target));
        expect(await hook.getCurrent().generate()).toBe(true);
        expect(computer.readText(IGNORE)).toBe('*.log\nproject-map.md\n.gitignore\n');
        expect(router.spies.push).not.toHaveBeenCalled();
        boundary.confirm = true;
        await hook.getCurrent().generate();
        expect(router.spies.push).toHaveBeenCalledTimes(1);
    });

    it('stops when only the beginning of the ignore file was written, and says so', async () => {
        use({ files: { [IGNORE]: '*.log\n' } });
        computer.beforeNext(RPC_METHODS.READ_FILE, () => undefined);
        computer.beforeNext(RPC_METHODS.READ_FILE, () => computer.setFile(IGNORE, '*.l'));
        const hook = await renderHook(() => useProjectMapNewSession(target));
        expect(await hook.getCurrent().generate()).toBe(false);
        // What was there before can be put right by hand.
        expect(modal.spies.alert).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('*.log'));
        expect(router.spies.push).not.toHaveBeenCalled();
    });

    it('does not make a project folder that was deleted meanwhile, and says so', async () => {
        use({ folders: ['/w'] });
        const hook = await renderHook(() => useProjectMapNewSession(target));
        expect(await hook.getCurrent().generate()).toBe(false);
        expect(computer.hasFolder('/w/app')).toBe(false);
        expect(computer.calls.map((call) => call.method)).toEqual([RPC_METHODS.STAT_FILE]);
        expect(modal.spies.alert).toHaveBeenCalledTimes(1);
        expect(router.spies.push).not.toHaveBeenCalled();
    });
});
