/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', async () => vi.importActual('react-native-web'));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { useHoldTreePlace } = await import('./useHoldTreePlace');

/** The list as the browser lays it out: the groups `groupsPx` high at its start, the folder tree under them. */
function mountList(startPx = 400) {
    let groupsPx = startPx;
    let resized: (() => void) | null = null;
    vi.stubGlobal('ResizeObserver', class {
        constructor(callback: () => void) { resized = callback; }
        observe() {}
        disconnect() { resized = null; }
    });
    // jsdom has no layout engine: the two boxes follow the scroll position as a browser's do.
    const scrollTop = () => document.querySelector('[data-testid="scroller"]')!.scrollTop;
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function box(this: HTMLElement) {
        return this.dataset.testid === 'groups' ? new DOMRect(0, 100 - scrollTop(), 300, groupsPx) : new DOMRect(0, 100, 300, 600);
    });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    function List() {
        const groups = React.useRef<HTMLDivElement>(null);
        useHoldTreePlace(groups as never);
        return <div data-testid="scroller" style={{ overflowY: 'auto' }}><div><div ref={groups} data-testid="groups" /></div></div>;
    }
    act(() => root.render(<List />));
    const scroller = container.querySelector<HTMLElement>('[data-testid="scroller"]')!;
    const groups = container.querySelector<HTMLElement>('[data-testid="groups"]')!;
    return {
        scroller,
        scrollTo: (offset: number) => {
            scroller.scrollTop = offset;
            scroller.dispatchEvent(new Event('scroll'));
        },
        resizeGroups: (px: number, browserMovesBy = 0) => {
            groupsPx = px;
            scroller.scrollTop += browserMovesBy;
            resized?.();
        },
        /** Where the tree starts on the screen. */
        treeTop: () => groups.getBoundingClientRect().bottom,
        unmount: () => act(() => root.unmount()),
        isWatched: () => resized !== null,
    };
}

describe('useHoldTreePlace', () => {
    let list: ReturnType<typeof mountList>;
    beforeEach(() => { list = mountList(); });
    const unmount = () => {
        list.unmount();
        document.body.replaceChildren();
    };
    afterEach(() => {
        unmount();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('keeps the tree where it is while the groups above it, scrolled out of sight, change their height', () => {
        list.scrollTo(520);
        const before = list.treeTop();

        list.resizeGroups(444);
        expect(list.treeTop()).toBe(before);
        list.resizeGroups(414);
        list.resizeGroups(370);
        expect(list.treeTop()).toBe(before);
    });

    it('adds nothing where the browser already kept the place', () => {
        list.scrollTo(520);
        const before = list.treeTop();

        list.resizeGroups(444, 44);
        expect(list.treeTop()).toBe(before);
    });

    it('lets groups in sight push the tree, and holds it once they are scrolled away', () => {
        list.resizeGroups(444);
        expect(list.scroller.scrollTop).toBe(0);
        list.scrollTo(300);
        list.resizeGroups(488);
        expect(list.scroller.scrollTop).toBe(300);

        list.scrollTo(500);
        list.resizeGroups(518);
        expect(list.scroller.scrollTop).toBe(530);
    });

    it('starts at the top when the groups fill in after the list is there', () => {
        unmount();
        list = mountList(0);

        list.resizeGroups(400);
        expect(list.scroller.scrollTop).toBe(0);
    });

    it('stops watching with the groups', () => {
        expect(list.isWatched()).toBe(true);
        list.unmount();
        expect(list.isWatched()).toBe(false);
    });
});
