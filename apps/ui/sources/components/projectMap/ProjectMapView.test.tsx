import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RPC_METHODS } from '@piggercode/protocol/rpc';

import { createExpoRouterMock, createModalModuleMock, renderScreen, standardCleanup, type RenderScreenResult } from '@/dev/testkit';
import { getPersistenceStorage } from '@/sync/domains/state/persistence';
import { storage } from '@/sync/domains/state/storage';
import { clearTempData, peekTempData } from '@/utils/sessions/tempDataStore';

import { createProjectMapTestMachine } from './projectMapTestHelpers';

type OpenMenu = Readonly<{
    items: ReadonlyArray<Readonly<{ id: string; rightElement?: unknown }>>;
    onSelect: (id: string) => void;
}>;

const boundary = vi.hoisted(() => ({
    rpc: null as null | ((request: unknown) => Promise<unknown>),
    clipboard: [] as string[],
    menu: null as OpenMenu | null,
    app: null as null | ReturnType<typeof import('@/dev/testkit/mocks/reactNative').createReactNativeAppStateEmitter>,
}));
const router = createExpoRouterMock();
const modal = createModalModuleMock();

vi.mock('react-native', async () => {
    const { createReactNativeAppStateEmitter, createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    boundary.app ??= createReactNativeAppStateEmitter();
    return createReactNativeWebMock({ AppState: boundary.app.appState });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@react-navigation/native', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    // The real hook keeps state too, so a page that calls it only now and then breaks here as it does in the app.
    return { ...createReactNavigationNativeMock(), useIsFocused: () => React.useState(true)[0] };
});
vi.mock('expo-router', () => router.module);
vi.mock('expo-clipboard', () => ({
    setStringAsync: async (text: string) => {
        boundary.clipboard.push(text);
        return true;
    },
}));
vi.mock('@/modal', () => modal.module);
// The popover portal is not rendered by the test renderer; the menu's items and selection are the contract.
vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: (props: OpenMenu & { trigger: (args: { open: boolean; toggle: () => void }) => React.ReactNode }) => {
        boundary.menu = props;
        return React.createElement('DropdownMenu', null, props.trigger({ open: false, toggle: () => {} }));
    },
}));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: (request: unknown) => boundary.rpc!(request),
}));
// What the user sets here is sent to the account through the connection to the relay; the page sees it at once.
vi.mock('@/sync/store/settingsWriters', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/store/settingsWriters')>(),
    useApplySettings: () => (delta: object) => storage.getState().applySettingsLocal(delta),
}));
vi.mock('@/sync/domains/state/storage', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/domains/state/storage')>(),
    useSessionExplorerMachines: () => [{ machineId: 'm1', serverId: 's1', label: 'studio', homeDir: '/w' }],
}));

const { ProjectMapView } = await import('./ProjectMapView');

const FILE = '/w/app/.piggercode/project-map.md';
const MAP = '# Shop\n\n- Pages `src/pages`：what people see\n  - [ ] Coupons：take money off\n- Server\n';
let computer: ReturnType<typeof createProjectMapTestMachine>;

function use(initial: Parameters<typeof createProjectMapTestMachine>[0]) {
    computer = createProjectMapTestMachine(initial);
    boundary.rpc = computer.rpc as never;
}

/** Lets the in-memory computer answer everything it was asked, and the page take it in. */
const settled = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });

/** Gives the page its width, as the platform does when it comes on the screen. */
const layOut = (screen: RenderScreenResult, width = 1100) => {
    const page = screen.findByTestId('project-map-page');
    if (page) act(() => page.props.onLayout({ nativeEvent: { layout: { width } } }));
};

type Around = Omit<React.ComponentProps<typeof ProjectMapView>, 'serverId' | 'machineId' | 'folder'>;
const page = (around?: Around) => <ProjectMapView serverId="s1" machineId="m1" folder="/w/app" {...around} />;

async function openPage(width?: number, around?: Around): Promise<RenderScreenResult> {
    const screen = await renderScreen(page(around));
    await settled();
    layOut(screen, width);
    return screen;
}

/** Something changes around a page that stays open. */
const change = async (screen: RenderScreenResult, around: Around) => {
    await screen.update(page(around));
    await settled();
    layOut(screen);
};

const press = async (screen: RenderScreenResult, testID: string) => {
    await screen.pressByTestIdAsync(testID);
    await settled();
};
/** Presses an entry of the page's menu. */
const choose = async (id: string) => {
    act(() => boundary.menu!.onSelect(id));
    await settled();
};
const menuEntry = (id: string) => boundary.menu!.items.find((item) => item.id === id);
const has = (screen: RenderScreenResult, testID: string) => screen.findByTestId(testID) !== null;
const value = (screen: RenderScreenResult, testID: string) => screen.findByTestId(testID)?.props.value;
const promptText = (screen: RenderScreenResult) => String(screen.findByTestId('project-map-prompt')?.props.children ?? '');
/** A key pressed on the map, the way the browser reports it. */
const key = async (screen: RenderScreenResult, name: string, extra: Record<string, unknown> = {}) => {
    const event = {
        key: name, nativeEvent: { isComposing: false }, target: { getAttribute: () => 'treeitem' }, preventDefault: vi.fn(), stopPropagation: vi.fn(), ...extra,
    };
    act(() => screen.findByTestId('project-map')!.props.onKeyDownCapture(event));
    await settled();
    return event;
};
/** Escape pressed on the page, or in its panel, which has the key before a field in it. */
const escape = async (screen: RenderScreenResult, extra: Record<string, unknown> = {}, inPanel = false) => {
    const event = {
        key: 'Escape', nativeEvent: { isComposing: false }, target: { tagName: 'DIV' }, preventDefault: vi.fn(), stopPropagation: vi.fn(), ...extra,
    };
    act(() => {
        if (inPanel) screen.findByTestId('project-map-panel')!.props.onKeyDownCapture(event);
        else screen.findByTestId('project-map-page')!.props.onKeyDown(event);
    });
    await settled();
    return event;
};

beforeEach(() => {
    boundary.clipboard = [];
    modal.spies.alert.mockClear();
    clearTempData();
    getPersistenceStorage().clearAll();
    router.spies.push.mockClear();
});
afterEach(() => {
    vi.unstubAllGlobals();
    standardCleanup();
});

describe('the page without a map', () => {
    it('offers only another try when it is not known whether there is one', async () => {
        use({ files: { [FILE]: MAP } });
        computer.beforeNext(RPC_METHODS.READ_FILE, () => ({ success: false, error: 'EACCES: permission denied' }));
        const screen = await openPage();
        expect(screen.getTextContent()).toContain('EACCES: permission denied');
        expect(has(screen, 'project-map-generate')).toBe(false);

        await press(screen, 'project-map-open-again');
        expect(has(screen, 'project-map-page')).toBe(true);
    });

    it('does not offer to write over something else that has its name', async () => {
        use({ folders: [FILE] });
        const screen = await openPage();
        expect(has(screen, 'project-map-broken')).toBe(true);
        expect(has(screen, 'project-map-generate')).toBe(false);
    });

    it('still shows what the map said last when its file is gone', async () => {
        use({ files: { [FILE]: MAP } });
        const first = await openPage();
        await act(async () => first.tree.unmount());
        computer.removeFile(FILE);

        const screen = await openPage();
        await press(screen, 'project-map-see-earlier');
        expect(value(screen, 'project-map-text')).toBe(MAP);
        expect(has(screen, 'project-map-text-apply')).toBe(false);
    });
});

describe('the page with a map', () => {
    it('shows every part, and what is known about the one that is pressed', async () => {
        use({ files: { [FILE]: MAP } });
        const screen = await openPage();
        for (const name of ['Shop', 'Pages', 'Coupons', 'Server']) expect(has(screen, `project-map-item:${name}`)).toBe(true);
        expect(has(screen, 'project-map-item-editor')).toBe(false);

        await press(screen, 'project-map-item:Pages');
        expect(value(screen, 'project-map-field-name')).toBe('Pages');
        expect(value(screen, 'project-map-field-about')).toBe('what people see');
        expect(value(screen, 'project-map-field-path')).toBe('src/pages');
    });

    it('has the map to itself until something is chosen, and again once that is closed', async () => {
        use({ files: { [FILE]: MAP } });
        for (const width of [1100, 590, 390]) {
            const screen = await openPage(width);
            expect(has(screen, 'project-map-panel'), `${width}`).toBe(false);
            await press(screen, 'project-map-item:Server');
            expect(has(screen, 'project-map-panel'), `${width}`).toBe(true);
            await press(screen, 'project-map-panel-close');
            expect(has(screen, 'project-map-panel'), `${width}`).toBe(false);
            expect(screen.findByTestId('project-map-item:Server')!.props['aria-selected'], `${width}`).toBe(false);

            await press(screen, 'project-map-prompt-all');
            expect(has(screen, 'project-map-panel'), `${width}`).toBe(true);
            await press(screen, 'project-map-panel-close');
            expect(has(screen, 'project-map-panel'), `${width}`).toBe(false);
            await act(async () => screen.tree.unmount());
        }
    });

    it('scrolls all of the panel where little of it can be seen, not only its middle', async () => {
        use({ files: { [FILE]: MAP } });
        const screen = await openPage();
        await press(screen, 'project-map-prompt-all');
        const scrolls = (testID: string) => screen.findByTestId('project-map-panel-scroll')!.findAll((node) => node.props.testID === testID).length > 0;
        for (const [height, whole] of [[460, false], [120, true], [460, false]] as const) {
            act(() => screen.findByTestId('project-map-panel')!.props.onLayout({ nativeEvent: { layout: { height } } }));
            expect(scrolls('project-map-prompt'), `${height}`).toBe(true);
            expect(scrolls('project-map-panel-close'), `${height}`).toBe(whole);
            expect(scrolls('project-map-new-session'), `${height}`).toBe(whole);
            expect(has(screen, 'project-map-panel-close'), `${height}`).toBe(true);
            expect(has(screen, 'project-map-new-session'), `${height}`).toBe(true);
        }
    });

    it('shows the prompt of an item only when there is something to do inside it', async () => {
        use({ files: { [FILE]: MAP } });
        const screen = await openPage();
        await press(screen, 'project-map-item:Server');
        expect(has(screen, 'project-map-prompt-section')).toBe(false);
        expect(has(screen, 'project-map-new-session')).toBe(false);
        await press(screen, 'project-map-item:Pages');
        expect(promptText(screen)).toContain('Coupons');
    });

    it('says how much of the file is not on the map, also while nothing is chosen, and opens the text there', async () => {
        use({ files: { [FILE]: MAP } });
        const complete = await openPage();
        expect(has(complete, 'project-map-off-map')).toBe(false);
        await act(async () => complete.tree.unmount());

        use({ files: { [FILE]: '# Shop\n\n- Pages\n\nWritten in spring.\nStill true.\n\n- Server\n' } });
        const screen = await openPage();
        await press(screen, 'project-map-off-map');
        expect(value(screen, 'project-map-text')).toContain('Written in spring.');
    });

    it('explains itself from its menu', async () => {
        use({ files: { [FILE]: MAP } });
        await openPage();
        await choose('guide');
        expect(modal.spies.alert).toHaveBeenCalledTimes(1);
    });

    it('saves a description when its field is left', async () => {
        use({ files: { [FILE]: MAP } });
        const screen = await openPage();
        await press(screen, 'project-map-item:Server');
        act(() => screen.changeTextByTestId('project-map-field-about', 'orders and money'));
        expect(computer.writes()).toEqual([]);
        await act(async () => screen.findByTestId('project-map-field-about')!.props.onBlur());
        await settled();
        expect(computer.readText(FILE)).toContain('- Server：orders and money\n');
    });

    it.each([
        ['in a browser', (at: number, place: object) => ({ timeStamp: at, nativeEvent: place })],
        // There the event itself only says when it is handled.
        ['on a phone', (at: number, place: object) => ({ timeStamp: Date.now(), nativeEvent: { timestamp: at, ...place } })],
    ])('takes two quick presses in one place for a double one, by when they were made, %s', async (_where, eventOf) => {
        use({ files: { [FILE]: MAP } });
        const screen = await openPage();
        const pressAt = async (at: number, handledAt: number, card = 'Server', y = 100) => {
            const clock = vi.spyOn(Date, 'now').mockReturnValue(handledAt);
            act(() => screen.findByTestId(`project-map-item:${card}`)!.props.onPress(eventOf(at, { pageX: 40, pageY: y })));
            clock.mockRestore();
            await settled();
            return screen.findByTestId('project-map-name-input')?.props.defaultValue ?? null;
        };
        expect(await pressAt(100, 9000)).toBe(null);
        expect(await pressAt(1100, 9100)).toBe(null);
        expect(await pressAt(1300, 9900)).toBe('Server');
        await act(async () => { screen.findByTestId('project-map-name-input')!.props.onSubmitEditing(); });

        // The first press may have moved another card to that place: the double one is still for the first.
        expect(await pressAt(3000, 12000, 'Server', 100)).toBe(null);
        expect(await pressAt(3200, 12200, 'Pages', 103)).toBe('Server');
        await act(async () => { screen.findByTestId('project-map-name-input')!.props.onSubmitEditing(); });

        // Two cards, one quickly after the other.
        expect(await pressAt(5000, 14000, 'Server', 100)).toBe(null);
        expect(await pressAt(5200, 14200, 'Pages', 121)).toBe(null);
        expect(screen.findByTestId('project-map-item:Pages')!.props['aria-selected']).toBe(true);
    });

    it('turns a part that was filled in into a session with the prompt', async () => {
        use({ files: { [FILE]: MAP } });
        const screen = await openPage();
        expect(has(screen, 'project-map-new-session')).toBe(false);

        await press(screen, 'project-map-item:Server');
        await press(screen, 'project-map-add-todo');
        act(() => screen.changeTextByTestId('project-map-name-input', 'Refunds'));
        act(() => screen.findByTestId('project-map-name-input')!.props.onSubmitEditing());
        await settled();
        expect(computer.readText(FILE)).toContain('- Server\n  - [ ] Refunds\n');

        expect(promptText(screen)).toContain('Refunds');
        expect(promptText(screen)).not.toContain('Coupons');
        await press(screen, 'project-map-new-session');
        const { params } = router.spies.push.mock.calls[0]![0] as { params: { directory: string; dataId: string } };
        expect(params.directory).toBe('/w/app');
        expect(peekTempData<{ prompt: string }>(params.dataId)?.prompt).toContain('Refunds');
    });

    it('puts the whole map into the prompt only on request, without what is unticked', async () => {
        use({ files: { [FILE]: `${MAP}  - [ ] Refunds\n` } });
        const screen = await openPage();
        await press(screen, 'project-map-prompt-all');
        expect(promptText(screen)).toContain('Refunds');
        await press(screen, 'project-map-tick:Refunds');
        expect(promptText(screen)).toContain('Coupons');
        expect(promptText(screen)).not.toContain('Refunds');

        // What was left out stays left out while the panel is closed, and wherever the item comes up next.
        await press(screen, 'project-map-panel-close');
        await press(screen, 'project-map-item:Server');
        expect(has(screen, 'project-map-no-prompt')).toBe(true);
        await press(screen, 'project-map-prompt-all');
        expect(promptText(screen)).toContain('Coupons');
        expect(promptText(screen)).not.toContain('Refunds');

        await press(screen, 'project-map-copy-prompt');
        expect(boundary.clipboard).toHaveLength(1);
        expect(boundary.clipboard[0]!.trimEnd()).toBe(promptText(screen));
        expect(has(screen, 'project-map-copied')).toBe(true);
    });

    it('does not start a session about a map that could not be saved, and says why', async () => {
        use({ files: { [FILE]: MAP } });
        const screen = await openPage();
        await press(screen, 'project-map-item:Pages');
        act(() => screen.changeTextByTestId('project-map-field-note', 'by Friday'));
        computer.beforeNext(RPC_METHODS.WRITE_FILE, () => ({ success: false, error: 'ENOSPC: no space left on device' }));
        await press(screen, 'project-map-new-session');
        expect(router.spies.push).not.toHaveBeenCalled();
        expect(has(screen, 'project-map-notice:failed')).toBe(true);
        expect(screen.getTextContent()).toContain('ENOSPC: no space left on device');

        await press(screen, 'project-map-notice-retry');
        expect(has(screen, 'project-map-notice:failed')).toBe(false);
        expect(computer.readText(FILE)).toContain('by Friday');
    });

    it('does not start a session from a map that is another one by now, but shows that one first', async () => {
        use({ files: { [FILE]: `${MAP}  - [ ] Refunds\n` } });
        const screen = await openPage();
        await press(screen, 'project-map-prompt-all');
        computer.setFile(FILE, `${MAP}  - [x] Refunds\n`); // an agent finished it meanwhile
        await press(screen, 'project-map-new-session');
        expect(router.spies.push).not.toHaveBeenCalled();
        expect(has(screen, 'project-map-look-first')).toBe(true);
        expect(has(screen, 'project-map-notice:earlier')).toBe(false); // nothing is missing on the map

        await press(screen, 'project-map-new-session');
        const { params } = router.spies.push.mock.calls[0]![0] as { params: { dataId: string } };
        expect(peekTempData<{ prompt: string }>(params.dataId)?.prompt).not.toContain('Refunds');
    });

    it('lets the user choose when the file was changed meanwhile, and keeps the other version to read', async () => {
        use({ files: { [FILE]: MAP } });
        const screen = await openPage();
        await press(screen, 'project-map-item:Server');
        const theirs = '# Shop\n\n- Pages\n- Warehouse\n';
        computer.setFile(FILE, theirs);
        await press(screen, 'project-map-remove');
        expect(has(screen, 'project-map-notice:conflict')).toBe(true);
        expect(computer.readText(FILE)).toBe(theirs);

        await press(screen, 'project-map-notice-use-theirs');
        expect(has(screen, 'project-map-item:Warehouse')).toBe(true);
        await press(screen, 'project-map-notice-see-earlier');
        expect(value(screen, 'project-map-text')).not.toContain('Server');
        expect(value(screen, 'project-map-text')).toContain('Coupons');
        await press(screen, 'project-map-text-close');
        await press(screen, 'project-map-notice-put-away');
        expect(has(screen, 'project-map-notice:earlier')).toBe(false);
    });

    it('says when only the beginning of the map is in the file, and writes it whole on request', async () => {
        use({ files: { [FILE]: MAP } });
        const screen = await openPage();
        await press(screen, 'project-map-item:Server');
        computer.beforeNext(RPC_METHODS.READ_FILE, () => computer.setFile(FILE, '# Shop\n\n- Pages'));
        await press(screen, 'project-map-remove');
        expect(has(screen, 'project-map-notice:cut-short')).toBe(true);
        await press(screen, 'project-map-notice-use-mine');
        expect(computer.readText(FILE)).toBe('# Shop\n\n- Pages `src/pages`：what people see\n  - [ ] Coupons：take money off\n');
        expect(has(screen, 'project-map-notice:cut-short')).toBe(false);
        expect(has(screen, 'project-map-notice:earlier')).toBe(true);
    });

    it('saves what is being typed when the page is left, and reads the file again when it is looked at again', async () => {
        const turn = async (state: 'active' | 'background') => {
            act(() => boundary.app!.emit(state));
            await settled();
        };
        use({ files: { [FILE]: MAP } });
        const screen = await openPage();
        await press(screen, 'project-map-item:Server');
        act(() => screen.changeTextByTestId('project-map-field-about', 'orders'));
        await turn('background');
        expect(computer.readText(FILE)).toContain('- Server：orders\n');

        computer.setFile(FILE, `${MAP}- Phone app\n`);
        await turn('active');
        expect(has(screen, 'project-map-item:Phone app')).toBe(true);
        expect(has(screen, 'project-map-notice:earlier')).toBe(true);
    });

    it('does the same when another tab comes in front of it, and goes away again', async () => {
        use({ files: { [FILE]: MAP } });
        const screen = await openPage();
        await press(screen, 'project-map-item:Server');
        act(() => screen.changeTextByTestId('project-map-field-about', 'orders'));
        await change(screen, { isActive: false });
        expect(computer.readText(FILE)).toContain('- Server：orders\n');

        computer.setFile(FILE, `${MAP}- Phone app\n`);
        await change(screen, { isActive: false, isAgentWorking: true });
        await change(screen, { isActive: false });
        expect(has(screen, 'project-map-item:Phone app')).toBe(false);
        await change(screen, { isActive: true });
        expect(has(screen, 'project-map-item:Phone app')).toBe(true);
    });

    it('shows what the agent beside it wrote as soon as that has finished', async () => {
        use({ folders: ['/w/app'] });
        const screen = await openPage(1100, { isAgentWorking: true });
        expect(has(screen, 'project-map-none')).toBe(true);
        computer.setFile(FILE, MAP);
        await change(screen, { isAgentWorking: false });
        expect(has(screen, 'project-map-item:Coupons')).toBe(true);

        computer.setFile(FILE, `${MAP}- Phone app\n`);
        await change(screen, { isAgentWorking: true });
        await change(screen, { isAgentWorking: false });
        expect(has(screen, 'project-map-item:Phone app')).toBe(true);
    });

    it('reads the file again when its window is the one in front again', async () => {
        const host = new EventTarget();
        vi.stubGlobal('window', host);
        use({ files: { [FILE]: MAP } });
        const screen = await openPage();
        computer.setFile(FILE, `${MAP}- Phone app\n`);
        act(() => { host.dispatchEvent(new Event('focus')); });
        await settled();
        expect(has(screen, 'project-map-item:Phone app')).toBe(true);
    });

    it('goes on with a new part after another window was used for a moment', async () => {
        use({ files: { [FILE]: MAP } });
        const screen = await openPage();
        await press(screen, 'project-map-item:Server');
        await press(screen, 'project-map-add-inside');

        vi.stubGlobal('document', { hasFocus: () => false });
        act(() => screen.findByTestId('project-map-name-input')!.props.onBlur());
        vi.unstubAllGlobals();
        expect(has(screen, 'project-map-name-input')).toBe(true);

        act(() => screen.changeTextByTestId('project-map-name-input', 'Orders'));
        act(() => screen.findByTestId('project-map-name-input')!.props.onBlur());
        await settled();
        expect(computer.readText(FILE)).toContain('- Server\n  - [ ] Orders\n');
    });

    it('takes changes made to the text, and drops them when they are not wanted', async () => {
        use({ files: { [FILE]: MAP } });
        const screen = await openPage();
        await choose('text');
        expect(value(screen, 'project-map-text')).toBe(MAP);
        act(() => screen.changeTextByTestId('project-map-text', `${MAP}- Phone app\n`));
        await press(screen, 'project-map-text-close');
        layOut(screen);
        expect(has(screen, 'project-map-item:Server')).toBe(true);
        expect(has(screen, 'project-map-item:Phone app')).toBe(false);

        await choose('text');
        act(() => screen.changeTextByTestId('project-map-text', `${MAP}- Phone app\n`));
        await press(screen, 'project-map-text-apply');
        layOut(screen);
        expect(has(screen, 'project-map-item:Phone app')).toBe(true);
        expect(computer.readText(FILE)).toBe(`${MAP}- Phone app\n`);
    });

    it('goes on with a text that was not applied when the page was closed', async () => {
        use({ files: { [FILE]: MAP } });
        const first = await openPage();
        await choose('text');
        act(() => first.changeTextByTestId('project-map-text', `${MAP}- Phone app\n`));
        await act(async () => first.tree.unmount());

        const screen = await openPage();
        expect(value(screen, 'project-map-text')).toBe(`${MAP}- Phone app\n`);
        expect(computer.writes()).toEqual([]);
        await press(screen, 'project-map-text-apply');
        layOut(screen);
        expect(has(screen, 'project-map-item:Phone app')).toBe(true);
        expect(computer.readText(FILE)).toBe(`${MAP}- Phone app\n`);
    });

    it('never lets a newer version of the file slip in under a text that is being changed', async () => {
        use({ files: { [FILE]: MAP } });
        const screen = await openPage();
        let arrive = () => {};
        computer.beforeNext(RPC_METHODS.READ_FILE, () => new Promise((resolve) => {
            const newer = `${MAP}- Phone app\n`;
            arrive = () => {
                computer.setFile(FILE, newer);
                resolve({ success: true, content: Buffer.from(newer).toString('base64') });
            };
        }));
        act(() => boundary.app!.emit('background'));
        act(() => boundary.app!.emit('active')); // the file is read again
        await choose('text');
        arrive();
        await settled();
        act(() => screen.changeTextByTestId('project-map-text', `${MAP}- Bills\n`));
        await press(screen, 'project-map-text-apply');
        layOut(screen);
        expect(has(screen, 'project-map-notice:conflict')).toBe(true);
        expect(computer.readText(FILE)).toBe(`${MAP}- Phone app\n`);
    });

    it('shows in an open field what the map says, once that is not what was typed there', async () => {
        use({ files: { [FILE]: MAP } });
        const screen = await openPage();
        await press(screen, 'project-map-item:Server');
        await press(screen, 'project-map-state:done');
        act(() => screen.changeTextByTestId('project-map-field-about', 'orders '));
        expect(value(screen, 'project-map-field-about')).toBe('orders ');
        // On a phone the field keeps the keyboard while a button is pressed, and while another app is used.
        await press(screen, 'project-map-undo');
        expect(value(screen, 'project-map-field-about')).toBe('');

        act(() => screen.changeTextByTestId('project-map-field-about', 'orders'));
        act(() => boundary.app!.emit('background'));
        await settled();
        computer.setFile(FILE, String(computer.readText(FILE)).replace('：orders', '：orders and money'));
        act(() => boundary.app!.emit('active'));
        await settled();
        expect(value(screen, 'project-map-field-about')).toBe('orders and money');
    });

    it('has a map it could not write back as it is only to read, and says how to change it', async () => {
        use({ files: { [FILE]: '# Shop\n\n- Pages `src/pages`：what people see\n\n  ```\n  x\n\n- Server\n' } });
        const screen = await openPage();
        await press(screen, 'project-map-item:Pages');
        const about = screen.findByTestId('project-map-field-about');
        expect(about?.props.children).toBe('what people see');
        expect(about?.props.onChangeText).toBeUndefined();
        expect(has(screen, 'project-map-state:todo')).toBe(false);
        expect(has(screen, 'project-map-add-todo')).toBe(false);
        expect(screen.getTextContent()).not.toContain('＋');
        await press(screen, 'project-map-notice-open-text');
        expect(has(screen, 'project-map-text-apply')).toBe(true);
    });

    it('has the whole way of adding under the map on a narrow page', async () => {
        use({ files: { [FILE]: MAP } });
        // Beside a session the page is as wide as the second of these, and still a map with a ＋ on its cards.
        for (const width of [1100, 590]) {
            const wide = await openPage(width);
            await press(wide, 'project-map-item:Pages');
            expect(has(wide, 'project-map-add-below'), `${width}`).toBe(true);
            expect(menuEntry('descriptions'), `${width}`).toBeDefined();
            expect(has(wide, 'project-map-add-todo-below'), `${width}`).toBe(false);
            await act(async () => wide.tree.unmount());
        }

        const narrow = await openPage(390);
        await press(narrow, 'project-map-item:Pages');
        expect(has(narrow, 'project-map-add-below')).toBe(false);
        expect(has(narrow, 'project-map-add-todo-below')).toBe(true);
        expect(menuEntry('descriptions')).toBeUndefined(); // a list always has them
    });

    it('stays as it is while another tab is in front of it', async () => {
        use({ files: { [FILE]: MAP } });
        const screen = await openPage();
        layOut(screen, 0);
        expect(menuEntry('descriptions')).toBeDefined(); // no list, which a page as narrow as that would have
    });

    it('leaves the descriptions out on request', async () => {
        use({ files: { [FILE]: MAP } });
        const screen = await openPage();
        expect(menuEntry('descriptions')!.rightElement).toBeTruthy();
        expect(screen.getTextContent()).toContain('what people see');
        await choose('descriptions');
        expect(menuEntry('descriptions')!.rightElement).toBeFalsy();
        expect(screen.getTextContent()).not.toContain('what people see');
        // The chosen card stays as large as it was: what it is for is said in the panel.
        await press(screen, 'project-map-item:Pages');
        expect(screen.getTextContent()).not.toContain('what people see');
        expect(value(screen, 'project-map-field-about')).toBe('what people see');
    });
});

describe('a map that follows its project', () => {
    const SHOULD = MAP.replace('what people see', 'what customers see') + '- Phone app\n';
    const status = (screen: RenderScreenResult) => String(screen.findByTestId('project-map-status')?.props.children ?? '');
    const looks = () => computer.updates.asked.length;

    beforeEach(() => use({ files: { [FILE]: MAP } }));
    afterEach(() => act(() => storage.getState().applySettingsLocal({ projectMapAutoUpdate: true })));

    it('is brought up to date when the page is opened, with a mark on each part that changed until that is undone', async () => {
        computer.updates.answer = SHOULD;
        const screen = await openPage();
        await settled();
        expect(computer.readText(FILE)).toBe(SHOULD);
        for (const [name, marked] of [['Pages', true], ['Phone app', true], ['Server', false], ['Shop', false]] as const) {
            expect(has(screen, `project-map-updated:${name}`), name).toBe(marked);
            const { accessibilityLabel } = screen.findByTestId(`project-map-item:${name}`)!.props;
            expect(accessibilityLabel === name, name).toBe(!marked);
        }
        expect(status(screen)).toContain('2');

        await press(screen, 'project-map-undo');
        expect(has(screen, 'project-map-updated:Pages')).toBe(false);
        expect(computer.readText(FILE)).toBe(MAP);
    });

    it('is compared when it is come back to and when the agent beside it has finished, and not in between', async () => {
        const screen = await openPage();
        await settled();
        expect(looks()).toBe(1);

        await change(screen, { isAgentWorking: true });
        expect(looks()).toBe(1);
        await change(screen, { isAgentWorking: false });
        expect(looks()).toBe(2);
        await change(screen, { isActive: false });
        await change(screen, { isActive: false, isAgentWorking: true });
        await change(screen, { isActive: false });
        expect(looks()).toBe(2);
        await change(screen, { isActive: true });
        expect(looks()).toBe(3);

        // Another window is looked at for a moment.
        for (const state of ['background', 'active'] as const) act(() => boundary.app!.emit(state));
        await settled();
        expect(looks()).toBe(3);
    });

    it('waits until its window can be seen', async () => {
        act(() => boundary.app!.emit('background'));
        const screen = await openPage();
        await change(screen, { isAgentWorking: true });
        await change(screen, { isAgentWorking: false });
        expect(looks()).toBe(0);
        act(() => boundary.app!.emit('active'));
        await settled();
        expect(looks()).toBe(1);
    });

    it('is left alone while that is switched off', async () => {
        act(() => storage.getState().applySettingsLocal({ projectMapAutoUpdate: false }));
        const screen = await openPage();
        expect(looks()).toBe(0);
        expect(status(screen)).toBe('');
        // Whatever there was to say of a look, nothing is said of it once that is switched off again.
        const said = new Set<string>();
        for (const comes of [
            () => { computer.updates.answer = null; },
            () => { computer.updates.answer = { errorCode: 'usage_limit' }; },
            () => { computer.maps.computer = 'slow'; },
        ]) {
            comes();
            await choose('auto-update');
            await settled();
            expect(status(screen)).not.toBe('');
            said.add(status(screen));
            await choose('auto-update');
            expect(status(screen)).toBe('');
        }
        expect(looks()).toBe(3);
        expect(said.size).toBe(3);
    });

    it('is left as it is when the page is closed before the answer is there', async () => {
        const screen = await openPage();
        await settled();
        computer.updates.answer = SHOULD;
        await change(screen, { isActive: false });
        computer.beforeNext(RPC_METHODS.DAEMON_PROJECT_MAP_UPDATE_GET, () => { void screen.unmount(); });
        await screen.update(page({ isActive: true }));
        await settled();
        expect(looks()).toBe(2);
        expect(computer.readText(FILE)).toBe(MAP);
    });

    it('says why it could not be compared, in words of its own for every reason, and tries again on request', async () => {
        const screen = await openPage();
        await settled();
        const said = new Set<string>();
        const reasons = ['no_account', 'usage_limit', 'changes_unreadable', 'folder_unavailable', 'failed'];
        for (const errorCode of [...reasons, 'something_newer']) {
            computer.updates.answer = { errorCode };
            await change(screen, { isActive: false });
            await change(screen, { isActive: true });
            if (errorCode.includes('_')) expect(status(screen)).not.toContain(errorCode);
            said.add(status(screen));
        }
        expect(said.size).toBe(reasons.length); // one only a newer computer knows reads like `failed`
        const why = status(screen);
        computer.updates.answer = SHOULD;
        await press(screen, 'project-map-update-retry');
        await settled();
        expect(has(screen, 'project-map-item:Phone app')).toBe(true);
        expect(has(screen, 'project-map-update-retry')).toBe(false);
        expect(status(screen)).not.toBe(why);

        // There is nothing to try again on a computer that runs no AI.
        computer.updates.answer = { errorCode: 'agents_not_hosted' };
        await change(screen, { isActive: false });
        await change(screen, { isActive: true });
        expect(status(screen)).not.toBe('');
        expect(has(screen, 'project-map-update-retry')).toBe(false);
    });

    it('has one switch for all maps in the menu, and none on a map that can only be read', async () => {
        const screen = await openPage();
        expect(menuEntry('auto-update')!.rightElement).toBeTruthy();
        await choose('auto-update');
        expect(menuEntry('auto-update')!.rightElement).toBeFalsy();
        await act(async () => screen.tree.unmount());

        use({ files: { [FILE]: '# Shop\n\n- Pages\n\n  ```\n  x\n\n- Server\n' } });
        await openPage();
        expect(menuEntry('auto-update')).toBeUndefined();
    });
});

describe('the keyboard on the map', () => {
    it('adds inside with Tab, below with Enter, and takes one away with Delete', async () => {
        use({ files: { [FILE]: MAP } });
        const screen = await openPage();
        await press(screen, 'project-map-item:Server');
        await key(screen, 'Tab');
        act(() => screen.changeTextByTestId('project-map-name-input', 'Refunds'));
        await key(screen, 'Enter');
        await key(screen, 'Enter');
        act(() => screen.changeTextByTestId('project-map-name-input', 'Invoices'));
        await key(screen, 'Enter');
        expect(computer.readText(FILE)).toContain('- Server\n  - [ ] Refunds\n  - [ ] Invoices\n');

        await key(screen, 'Delete');
        expect(computer.readText(FILE)).toContain('- Server\n  - [ ] Refunds\n');
        expect(computer.readText(FILE)).not.toContain('Invoices');
    });

    it('leaves the keys to an input method that is choosing characters', async () => {
        use({ files: { [FILE]: MAP } });
        const screen = await openPage();
        await press(screen, 'project-map-item:Server');
        await key(screen, 'Tab');
        act(() => screen.changeTextByTestId('project-map-name-input', 'tuikuan'));
        const composing = [await key(screen, 'Enter', { nativeEvent: { isComposing: true } }), await key(screen, 'Enter', { keyCode: 229 })];
        for (const event of composing) expect(event.preventDefault).not.toHaveBeenCalled();
        expect(has(screen, 'project-map-name-input')).toBe(true);
        expect(computer.writes()).toEqual([]);
    });

    it('leaves out a new part that was given no name', async () => {
        use({ files: { [FILE]: MAP } });
        const screen = await openPage();
        await press(screen, 'project-map-item:Server');
        await key(screen, 'Tab');
        await key(screen, 'Escape');
        expect(has(screen, 'project-map-name-input')).toBe(false);
        expect(value(screen, 'project-map-field-name')).toBe('Server');
        expect(computer.writes()).toEqual([]);
    });

    it('closes the panel with Escape, from the map and from a field, and keeps what was typed there', async () => {
        use({ files: { [FILE]: MAP } });
        const screen = await openPage();
        await press(screen, 'project-map-item:Server');
        act(() => screen.changeTextByTestId('project-map-field-about', 'orders'));
        const composing = await escape(screen, { nativeEvent: { isComposing: true } }, true);
        expect(composing.preventDefault).not.toHaveBeenCalled();
        expect(has(screen, 'project-map-panel')).toBe(true);

        expect((await escape(screen, {}, true)).preventDefault).toHaveBeenCalled();
        expect(has(screen, 'project-map-panel')).toBe(false);
        expect(computer.readText(FILE)).toContain('- Server：orders\n');

        await press(screen, 'project-map-item:Server');
        expect((await escape(screen)).preventDefault).toHaveBeenCalled();
        expect(has(screen, 'project-map-panel')).toBe(false);
        // With nothing left to close here, the key belongs to what is around the page.
        expect((await escape(screen)).preventDefault).not.toHaveBeenCalled();
    });
});
