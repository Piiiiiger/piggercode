import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RPC_METHODS } from '@piggercode/protocol/rpc';

import { createExpoRouterMock, createModalModuleMock, renderScreen, standardCleanup, type RenderScreenResult } from '@/dev/testkit';
import { getPersistenceStorage } from '@/sync/domains/state/persistence';
import { storage } from '@/sync/domains/state/storage';
import { clearTempData, peekTempData } from '@/utils/sessions/tempDataStore';

import { createProjectMapTestMachine } from './projectMapTestHelpers';

const boundary = vi.hoisted(() => ({
    rpc: null as null | ((request: unknown) => Promise<unknown>),
    clipboard: [] as string[],
    app: null as null | ReturnType<typeof import('@/dev/testkit/mocks/reactNative').createReactNativeAppStateEmitter>,
}));
const router = createExpoRouterMock();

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
vi.mock('@/modal', () => createModalModuleMock().module);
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

beforeEach(() => {
    boundary.clipboard = [];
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
        await press(screen, 'project-map-scope:all');
        expect(promptText(screen)).toContain('Refunds');
        await press(screen, 'project-map-tick:Refunds');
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
        await press(screen, 'project-map-scope:all');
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
        await press(screen, 'project-map-open-text');
        expect(value(screen, 'project-map-text')).toBe(MAP);
        act(() => screen.changeTextByTestId('project-map-text', `${MAP}- Phone app\n`));
        await press(screen, 'project-map-text-close');
        layOut(screen);
        expect(has(screen, 'project-map-item:Server')).toBe(true);
        expect(has(screen, 'project-map-item:Phone app')).toBe(false);

        await press(screen, 'project-map-open-text');
        act(() => screen.changeTextByTestId('project-map-text', `${MAP}- Phone app\n`));
        await press(screen, 'project-map-text-apply');
        layOut(screen);
        expect(has(screen, 'project-map-item:Phone app')).toBe(true);
        expect(computer.readText(FILE)).toBe(`${MAP}- Phone app\n`);
    });

    it('goes on with a text that was not applied when the page was closed', async () => {
        use({ files: { [FILE]: MAP } });
        const first = await openPage();
        await press(first, 'project-map-open-text');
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
        await press(screen, 'project-map-open-text');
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
            expect(has(wide, 'project-map-names-only'), `${width}`).toBe(true);
            expect(has(wide, 'project-map-add-todo-below'), `${width}`).toBe(false);
            await act(async () => wide.tree.unmount());
        }

        const narrow = await openPage(390);
        await press(narrow, 'project-map-item:Pages');
        expect(has(narrow, 'project-map-add-below')).toBe(false);
        expect(has(narrow, 'project-map-add-todo-below')).toBe(true);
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
            await press(screen, 'project-map-auto-update');
            await settled();
            expect(status(screen)).not.toBe('');
            said.add(status(screen));
            await press(screen, 'project-map-auto-update');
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

    it('has one switch for all maps, which is there while nothing is chosen', async () => {
        const screen = await openPage();
        expect(screen.findByTestId('project-map-auto-update')!.props['aria-checked']).toBe(true);
        await press(screen, 'project-map-item:Pages');
        expect(has(screen, 'project-map-auto-update')).toBe(false);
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
});
