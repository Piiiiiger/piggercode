import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PROJECT_MAP_GENERATION_ERROR_CODES } from '@piggercode/protocol';
import { RPC_METHODS } from '@piggercode/protocol/rpc';

import { createExpoRouterMock, createModalModuleMock, renderScreen, standardCleanup, type RenderScreenResult } from '@/dev/testkit';
import { getPersistenceStorage } from '@/sync/domains/state/persistence';
import { t } from '@/text';

import { createProjectMapTestMachine } from './projectMapTestHelpers';

const { DAEMON_PROJECT_MAP_GENERATION_START: START, DAEMON_PROJECT_MAP_GENERATION_GET: GET, DAEMON_PROJECT_MAP_GENERATION_STOP: STOP } = RPC_METHODS;

const boundary = vi.hoisted(() => ({
    rpc: null as null | ((request: unknown) => Promise<unknown>),
    computer: {} as Record<string, unknown>,
    installed: [] as string[],
    lastUsedAgent: null as string | null,
}));
const router = createExpoRouterMock();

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
vi.mock('expo-router', () => router.module);
vi.mock('@/modal', () => createModalModuleMock().module);
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: (request: unknown) => boundary.rpc!(request),
}));
// What a computer has installed is asked of the computer; that answer is given here.
vi.mock('@/components/sessions/shell/explorer/useInstalledAgentClis', () => ({
    useInstalledAgentClis: () => ({ installed: boundary.installed, detect: () => {} }),
}));
vi.mock('@/sync/domains/state/storage', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/domains/state/storage')>(),
    useSessionExplorerMachines: () => [boundary.computer],
    useSetting: (name: string) => (name === 'lastUsedAgent' ? boundary.lastUsedAgent : undefined),
}));

const { ProjectMapView } = await import('./ProjectMapView');

const FILE = '/w/app/.piggercode/project-map.md';
const MAP = '# Shop\n\n- Pages\n- Server\n';
let computer: ReturnType<typeof createProjectMapTestMachine>;

type Around = Omit<React.ComponentProps<typeof ProjectMapView>, 'serverId' | 'machineId' | 'folder'>;
const page = (around: Around) => <ProjectMapView serverId="s2" machineId="m1" folder="/w/app" {...around} />;

/** Lets the computer answer, and time go by for whoever waits to ask again. */
const pass = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

async function open(around: Around = {}): Promise<RenderScreenResult> {
    const screen = await renderScreen(page(around));
    await pass();
    return screen;
}
const press = async (screen: RenderScreenResult, testID: string) => {
    await screen.pressByTestIdAsync(testID);
    await pass();
};
const has = (screen: RenderScreenResult, testID: string) => screen.findByTestId(testID) !== null;
const asked = (method: string) => computer.maps.asked.filter((request) => request.method === method);
/** How the generation stands there from now on. */
const becomes = (change: Partial<NonNullable<typeof computer.maps.generation>>) => {
    computer.maps.generation = { ...computer.maps.generation!, ...change };
};

beforeEach(() => {
    vi.useFakeTimers();
    getPersistenceStorage().clearAll();
    router.spies.push.mockClear();
    boundary.computer = { machineId: 'm1', label: 'studio', homeDir: '/w', online: true, agentsHosted: true, daemonStateVersion: 1 };
    boundary.installed = ['claude', 'codex', 'agy'];
    boundary.lastUsedAgent = null;
    computer = createProjectMapTestMachine({ folders: ['/w/app'] });
    boundary.rpc = computer.rpc as never;
});
afterEach(() => {
    standardCleanup();
    vi.useRealTimers();
});

describe('making the map on the page itself', () => {
    it('has the project’s own computer make it, shows how that goes, and then the map', async () => {
        const screen = await open({ sessionAgentId: 'codex' });
        expect(screen.getTextContent()).toContain('studio · ~/app/.piggercode/project-map.md');

        await press(screen, 'project-map-generate');
        expect(asked(START)).toEqual([{ method: START, serverId: 's2', directory: '/w/app', agentId: 'codex', language: expect.stringMatching(/^(en|zh-Hans)$/) }]);
        expect(has(screen, 'project-map-under-way')).toBe(true);

        becomes({ elapsedMs: 74_000, lookingAt: 'src/pages' });
        await pass(2_000);
        expect(screen.getTextContent()).toContain('src/pages');
        expect(screen.getTextContent()).toContain('1m 14s');
        await pass(1_000);
        expect(screen.getTextContent()).toContain('1m 15s'); // counts on between two answers

        computer.setFile(FILE, MAP);
        becomes({ state: 'done' });
        await pass(2_000);
        expect(has(screen, 'project-map-page')).toBe(true);
        expect(router.spies.push).not.toHaveBeenCalled();
    });

    it('stops it on request, and offers to begin again', async () => {
        const screen = await open();
        await press(screen, 'project-map-generate');
        await press(screen, 'project-map-stop');
        expect(asked(STOP)).toEqual([expect.objectContaining({ generationId: computer.maps.generation!.generationId })]);
        expect(screen.findByTestId('project-map-stop')?.props.disabled).toBe(true);

        becomes({ state: 'stopped' });
        await pass(2_000);
        expect(has(screen, 'project-map-none')).toBe(true);
        expect(has(screen, 'project-map-generate')).toBe(true);
    });

    it('goes on while nobody looks, without being asked, and is there again when the page is', async () => {
        const screen = await open();
        await press(screen, 'project-map-generate');
        await screen.update(page({ isActive: false }));
        await pass();
        const before = computer.maps.asked.length;
        await pass(60_000);
        expect(computer.maps.asked).toHaveLength(before);

        becomes({ elapsedMs: 60_000, lookingAt: 'src/server' });
        const again = await open();
        expect(again.getTextContent()).toContain('src/server');
    });
});

describe('before its computer has said how it stands', () => {
    it('offers nothing yet', async () => {
        computer.maps.computer = 'slow';
        const screen = await open();
        expect(has(screen, 'project-map-none')).toBe(false);
        expect(has(screen, 'project-map-generate')).toBe(false);
    });
});

describe('who makes it', () => {
    it('is the agent of the session beside, else the one used last, else the first that the computer has', async () => {
        boundary.lastUsedAgent = 'agy';
        for (const [sessionAgentId, installed, expected] of [
            ['codex', ['claude', 'codex', 'agy'], 'codex'],
            ['codex', ['claude', 'agy'], 'agy'],
            [null, ['claude', 'codex', 'agy'], 'agy'],
            [null, ['codex'], 'codex'],
            [null, [], 'agy'], // not known yet what it has
        ] as const) {
            computer.maps.generation = null;
            computer.maps.asked.length = 0;
            boundary.installed = [...installed];
            const screen = await open({ sessionAgentId });
            expect(has(screen, 'project-map-agent:claude')).toBe(installed.length > 1);
            await press(screen, 'project-map-generate');
            expect(asked(START).map((request) => request.agentId)).toEqual([expected]);
            await screen.unmount();
        }
    });

    it('can be another one after it failed', async () => {
        const screen = await open({ sessionAgentId: 'claude' });
        await press(screen, 'project-map-generate');
        becomes({ state: 'failed', errorCode: 'usage_limit' });
        await pass(2_000);
        expect(screen.getTextContent()).toContain(t('projectMap.generate.because.usageLimit', { agent: 'Claude' }));

        await press(screen, 'project-map-agent:codex');
        await press(screen, 'project-map-generate');
        expect(asked(START).map((request) => request.agentId)).toEqual(['claude', 'codex']);
        expect(has(screen, 'project-map-under-way')).toBe(true);
    });
});

describe('when there is no map after all', () => {
    it('says why, in words of its own for every reason', async () => {
        const said = new Set<string>();
        const { invalidRequest: _never, changesUnreadable: _onlyOfUpdates, ...reasons } = PROJECT_MAP_GENERATION_ERROR_CODES;
        for (const errorCode of [...Object.values(reasons), 'something_newer']) {
            computer.maps.generation = { generationId: 'g', agentId: 'claude', state: 'failed', elapsedMs: 1, errorCode };
            const screen = await open();
            expect(has(screen, 'project-map-problem')).toBe(true);
            const text = screen.getTextContent();
            if (errorCode.includes('_')) expect(text).not.toContain(errorCode);
            said.add(text);
            await screen.unmount();
        }
        expect(said.size).toBe(Object.keys(reasons).length); // one only a newer computer knows reads like `failed`
    });

    it('shows a map that turned up meanwhile', async () => {
        const screen = await open();
        await press(screen, 'project-map-generate');
        computer.setFile(FILE, MAP);
        becomes({ state: 'failed', errorCode: 'map_exists' });
        await pass(2_000);
        expect(has(screen, 'project-map-page')).toBe(true);
    });

    it('says that it was cut short when its computer knows nothing of it any more', async () => {
        const screen = await open();
        await press(screen, 'project-map-generate');
        computer.maps.generation = null;
        await pass(2_000);
        expect(screen.getTextContent()).toContain(t('projectMap.generate.interruptedTitle'));
        await pass(10_000);
        expect(screen.getTextContent()).toContain(t('projectMap.generate.interruptedTitle'));

        await press(screen, 'project-map-generate');
        expect(has(screen, 'project-map-under-way')).toBe(true);
    });

    it('keeps what it knew while the computer is out of reach, and goes on when it is back', async () => {
        const screen = await open();
        await press(screen, 'project-map-generate');
        becomes({ lookingAt: 'src/pages' });
        await pass(2_000);
        computer.maps.computer = 'away';
        await pass(2_000);
        expect(screen.getTextContent()).toContain('src/pages');
        expect(screen.getTextContent()).toContain(t('projectMap.generate.outOfReach'));

        computer.maps.computer = 'ready';
        becomes({ lookingAt: 'src/server' });
        await pass(2_000);
        expect(screen.getTextContent()).toContain('src/server');
        expect(screen.getTextContent()).not.toContain(t('projectMap.generate.outOfReach'));
    });

    it('finds one that began although the answer to the press was lost', async () => {
        const screen = await open();
        computer.maps.computer = 'away';
        await press(screen, 'project-map-generate');
        expect(screen.getTextContent()).toContain(t('projectMap.generate.outOfReachTitle'));
        computer.maps.computer = 'ready';
        computer.maps.generation = { generationId: 'g', agentId: 'claude', state: 'running', elapsedMs: 5_000 };
        await pass(2_000);
        expect(has(screen, 'project-map-under-way')).toBe(true);
    });

    it('asks to update a computer whose PiggerCode cannot do it yet, unless it is just away', async () => {
        computer.maps.computer = 'old';
        expect((await open()).getTextContent()).toContain(t('projectMap.generate.outdatedTitle'));
        boundary.computer = { ...boundary.computer, online: false };
        expect((await open()).getTextContent()).toContain(t('projectMap.generate.outOfReachTitle'));
    });

    it('asks again by itself once that computer was updated, or is back', async () => {
        computer.maps.computer = 'old';
        const screen = await open();
        computer.maps.computer = 'ready';
        boundary.computer = { ...boundary.computer, daemonStateVersion: 2 };
        await screen.update(page({}));
        await pass();
        expect(has(screen, 'project-map-none')).toBe(true);
    });

    it('offers nothing on a computer that runs no agents', async () => {
        boundary.computer = { ...boundary.computer, agentsHosted: false };
        const screen = await open();
        expect(screen.getTextContent()).toContain(t('projectMap.generate.noAgentsTitle'));
        expect(has(screen, 'project-map-generate')).toBe(false);
    });
});
