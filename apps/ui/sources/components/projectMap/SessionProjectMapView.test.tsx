import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RPC_METHODS } from '@piggercode/protocol/rpc';

import { createExpoRouterMock, createModalModuleMock, renderScreen, standardCleanup, type RenderScreenResult } from '@/dev/testkit';
import { getPersistenceStorage } from '@/sync/domains/state/persistence';

import { createProjectMapTestMachine } from './projectMapTestHelpers';

const boundary = vi.hoisted(() => ({ rpc: null as null | ((request: unknown) => Promise<unknown>) }));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@react-navigation/native', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    return createReactNavigationNativeMock();
});
vi.mock('expo-router', () => createExpoRouterMock().module);
vi.mock('@/modal', () => createModalModuleMock().module);
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: (request: unknown) => boundary.rpc!(request),
}));

const { storage } = await import('@/sync/domains/state/storageStore');
const { SessionProjectMapView } = await import('./SessionProjectMapView');

const MAP = '# Shop\n\n- Pages\n- Server\n';
const fileIn = (folder: string) => `${folder}/.piggercode/project-map.md`;
const before = storage.getState();
let computer: ReturnType<typeof createProjectMapTestMachine>;

type Session = Readonly<{ path?: string | null; machineId?: string | null; working?: boolean; computerOnline?: boolean }>;

/** What the app knows of session `s`, on server `s1`. */
const know = (session: Session) => act(async () => {
    const { path = '/w/app', machineId = 'm1', working = false, computerOnline = true } = session;
    storage.setState((state) => ({
        ...state,
        machines: { m1: { id: 'm1', active: computerOnline, activeAt: 1, metadata: { host: 'studio' } } },
        sessions: {
            s: {
                id: 's', serverId: 's1', active: true, activeAt: Date.now(), presence: 'online', metadata: { path, machineId },
                // How a terminal session tells it: by its turn. Its sign of life never says "thinking".
                thinking: false, latestTurnStatus: working ? 'in_progress' : 'completed', latestTurnStatusObservedAt: Date.now(),
            },
        },
        getProjectForSession: () => null,
    } as never));
    await new Promise((resolve) => { setTimeout(resolve, 0); });
});

const has = (screen: RenderScreenResult, testID: string) => screen.findByTestId(testID) !== null;
/** Gives the page its width, as the platform does when it comes on the screen. */
const layOut = (screen: RenderScreenResult) => act(async () => {
    screen.findByTestId('project-map-page')?.props.onLayout({ nativeEvent: { layout: { width: 590 } } });
});

async function openMap(): Promise<RenderScreenResult> {
    const screen = await renderScreen(<SessionProjectMapView sessionId="s" isActive />);
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });
    await layOut(screen);
    return screen;
}

beforeEach(() => {
    getPersistenceStorage().clearAll();
    storage.setState({ ...before, sessions: {}, machines: {} }, true);
    computer = createProjectMapTestMachine({ files: { [fileIn('/w/app')]: MAP, [fileIn('/w/other')]: '# Other\n\n- Something else\n' } });
    boundary.rpc = computer.rpc as never;
});
afterEach(() => {
    standardCleanup();
    storage.setState(before, true);
});

describe('the project map beside a session', () => {
    it('is the map of the folder the session works in, on its computer and its server', async () => {
        await know({});
        const screen = await openMap();
        expect(has(screen, 'project-map-item:Server')).toBe(true);
        const reads = computer.calls.filter((call) => call.method === RPC_METHODS.READ_FILE);
        expect(reads).not.toEqual([]);
        for (const read of reads) expect(read).toMatchObject({ serverId: 's1', machineId: 'm1', path: fileIn('/w/app') });

        await know({ path: '/w/other' });
        await layOut(screen);
        expect(has(screen, 'project-map-item:Something else')).toBe(true);
        expect(has(screen, 'project-map-item:Server')).toBe(false);
    });

    it('stays as it is while the computer cannot be reached', async () => {
        await know({});
        const screen = await openMap();
        await screen.pressByTestIdAsync('project-map-item:Server');
        const asked = computer.calls.length;
        await know({ computerOnline: false });
        expect(screen.findByTestId('project-map-field-name')?.props.value).toBe('Server');
        await know({ computerOnline: true });
        expect(screen.findByTestId('project-map-field-name')?.props.value).toBe('Server');
        expect(computer.calls).toHaveLength(asked);
    });

    it('shows what the session wrote as soon as its turn has ended', async () => {
        await know({ working: true });
        const screen = await openMap();
        computer.setFile(fileIn('/w/app'), `${MAP}- Phone app\n`);
        await know({ working: true });
        expect(has(screen, 'project-map-item:Phone app')).toBe(false);
        await know({ working: false });
        expect(has(screen, 'project-map-item:Phone app')).toBe(true);
    });

    it('waits until the session is known, and says when its folder is not', async () => {
        const screen = await openMap();
        expect(has(screen, 'session-project-map-loading')).toBe(true);
        await know({ path: null, machineId: null });
        expect(has(screen, 'session-project-map-loading')).toBe(false);
        expect(has(screen, 'session-project-map-no-folder')).toBe(true);
        expect(computer.calls).toEqual([]);
    });
});
