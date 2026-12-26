/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProjectMapInView } from '../panel/projectMapPanelPlace';
import { createProjectMapTestMachine } from '../projectMapTestHelpers';
import type { ProjectMapCanvasHandle } from './ProjectMapCanvas';

const boundary = vi.hoisted(() => ({ rpc: null as null | ((request: unknown) => Promise<unknown>) }));
vi.mock('react-native', async () => vi.importActual('react-native-web'));
// The build picks this file for a browser by itself.
vi.mock('./ProjectMapStage', async () => vi.importActual('./ProjectMapStage.web'));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: (request: unknown) => boundary.rpc!(request),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { ProjectMapCanvas } = await import('./ProjectMapCanvas');
const { ProjectMapProvider } = await import('../projectMapContext');
const { createProjectMapController } = await import('../projectMapController');

const FILE = '/w/app/.piggercode/project-map.md';
const MAP = '# Shop\n\n- Pages：what people see\n  - Cart\n- Server：what they do not\n';
/** How large the map comes out by how it is drawn, as a browser would find by laying it out. */
type Sizes = Readonly<Record<'oneSide' | 'bothSides', Readonly<Record<'full' | 'namesOnly', readonly [number, number]>>>>;

const card = (title: string) => document.querySelector<HTMLElement>(`[data-testid="project-map-item:${title}"]`)!;
const isBefore = (a: Element, b: Element) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
const isOnBothSides = () => isBefore(card('Pages'), card('Shop')) !== isBefore(card('Server'), card('Shop'));
const hasDescriptions = () => document.body.textContent!.includes('what people see');

async function mountMap(sizes: Sizes, room: { width: number; height: number }) {
    const computer = createProjectMapTestMachine({ files: { [FILE]: MAP } });
    boundary.rpc = computer.rpc as never;
    const mapSize = () => sizes[isOnBothSides() ? 'bothSides' : 'oneSide'][hasDescriptions() ? 'full' : 'namesOnly'];
    const isStage = (element: HTMLElement) => element.dataset.testid === 'project-map-stage';
    const isSheet = (element: HTMLElement) => element.style.transformOrigin !== '';
    Element.prototype.scrollBy = () => {}; // which jsdom does not have
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function width(this: HTMLElement) {
        return isStage(this) ? room.width : isSheet(this) ? mapSize()[0] : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function height(this: HTMLElement) {
        return isStage(this) ? room.height : isSheet(this) ? mapSize()[1] : 0;
    });
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(() => room.width);
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(() => room.height);

    const controller = createProjectMapController({ serverId: 's1', machineId: 'm1', folder: '/w/app' });
    await controller.open();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const canvas = React.createRef<ProjectMapCanvasHandle>();
    const seen: ProjectMapInView[] = [];
    let setPageWidth: (width: number) => void = () => {};
    let setNamesOnly: (namesOnly: boolean) => void = () => {};
    function Page() {
        const [width, setWidth] = React.useState(room.width);
        const [namesOnly, onNamesOnlyChange] = React.useState(false);
        setPageWidth = setWidth;
        setNamesOnly = onNamesOnlyChange;
        const [onInView] = React.useState(() => (inView: ProjectMapInView) => { seen.push(inView); });
        const [nothing] = React.useState(() => () => {});
        return (
            <ProjectMapProvider value={controller}>
                <ProjectMapCanvas
                    ref={canvas} layout="both" width={width} namesOnly={namesOnly} onNamesOnlyChange={onNamesOnlyChange}
                    covered={null} onScale={nothing} onInView={onInView} onPressEmpty={nothing}
                />
            </ProjectMapProvider>
        );
    }
    act(() => root.render(<Page />));
    return {
        controller,
        focus: () => act(() => canvas.current!.focus()),
        seen,
        resizePage: (width: number) => {
            room.width = width;
            act(() => setPageWidth(width));
        },
        showDescriptions: (shown: boolean) => act(() => setNamesOnly(!shown)),
        unmount: async () => {
            act(() => root.unmount());
            await controller.close();
        },
    };
}

describe('the first look at a map', () => {
    let map: Awaited<ReturnType<typeof mountMap>>;
    const mount = async (...given: Parameters<typeof mountMap>) => {
        map = await mountMap(...given);
        return map;
    };
    beforeEach(() => { document.body.replaceChildren(); });
    afterEach(async () => {
        await map.unmount();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('is all of it with descriptions, when that can be read at once', async () => {
        await mount({ bothSides: { full: [1000, 700], namesOnly: [600, 400] }, oneSide: { full: [800, 1400], namesOnly: [500, 800] } }, { width: 900, height: 700 });
        expect([isOnBothSides(), hasDescriptions()]).toEqual([true, true]);
    });

    it('is the names, when the descriptions would make it too small to read', async () => {
        const { showDescriptions } = await mount(
            { bothSides: { full: [1500, 1000], namesOnly: [840, 820] }, oneSide: { full: [1100, 2000], namesOnly: [550, 1600] } },
            { width: 900, height: 740 },
        );
        expect([isOnBothSides(), hasDescriptions()]).toEqual([true, false]);
        // With them the two sides are too wide for the page; without them again they are not.
        showDescriptions(true);
        expect([isOnBothSides(), hasDescriptions()]).toEqual([false, true]);
        showDescriptions(false);
        expect([isOnBothSides(), hasDescriptions()]).toEqual([true, false]);
    });

    it('has the branches on one side where both do not fit, until the page is wider', async () => {
        const { resizePage } = await mount(
            { bothSides: { full: [1500, 1000], namesOnly: [1240, 800] }, oneSide: { full: [1100, 2000], namesOnly: [550, 1600] } },
            { width: 700, height: 740 },
        );
        expect([isOnBothSides(), hasDescriptions()]).toEqual([false, false]);
        resizePage(1000);
        expect([isOnBothSides(), hasDescriptions()]).toEqual([true, false]);
        resizePage(700);
        expect(isOnBothSides()).toBe(false);
    });

    it('tells the page on which side the chosen item is, and gives it the keyboard back', async () => {
        const { controller, focus, seen } = await mount(
            { bothSides: { full: [800, 600], namesOnly: [600, 400] }, oneSide: { full: [800, 1400], namesOnly: [500, 800] } }, { width: 900, height: 700 },
        );
        const { doc } = controller.store.getState();
        const [pages, server] = doc.root.children;
        const choose = (id: string | null) => {
            act(() => { controller.select(id); });
            return seen.at(-1)!;
        };
        expect(seen.at(-1)).toMatchObject({ room: { width: 900, height: 700 }, card: null, side: null });
        const sides = [choose(pages!.id).side, choose(server!.id).side];
        expect([...sides].sort()).toEqual(['left', 'right']);
        // What is inside a branch is on the side of that branch, and the project on neither.
        expect(choose(pages!.children[0]!.id).side).toBe(sides[0]);
        expect(choose(doc.root.id)).toMatchObject({ side: null, card: { left: expect.any(Number) } });

        choose(server!.id);
        focus();
        expect(document.activeElement).toBe(card('Server'));
        expect(choose(null).card).toBeNull();
    });
});
