/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProjectMapStageHandle, ProjectMapStageProps } from './projectMapStageTypes';

vi.mock('react-native', async () => vi.importActual('react-native-web'));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { ProjectMapStage } = await import('./ProjectMapStage.web');

type Size = { width: number; height: number };
const PAGE = { left: 100, top: 50 };

/** The stage in a page of `room`, with a map that is `map` large. jsdom has no layout: the boxes are where a browser has them. */
function mountStage(map: Size, room: Size, stacked = false) {
    const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
    const box = () => byTestId('project-map-stage');
    const frame = () => box().firstElementChild as HTMLElement;
    const sheet = () => frame().firstElementChild as HTMLElement;
    const scale = () => Number(/scale\(([\d.]+)\)/.exec(sheet().style.transform)?.[1] ?? 1);
    const shown = () => ({ width: parseFloat(frame().style.width) || 0, height: parseFloat(frame().style.height) || 0 });
    const padded = () => {
        const [y = 0, x = 0] = (frame()?.style.padding ?? '').split(' ').map((length) => parseFloat(length) || 0);
        return { x, y };
    };
    const framed = () => ({ width: shown().width + 2 * padded().x, height: shown().height + 2 * padded().y });
    let resized: (() => void) | null = null;
    vi.stubGlobal('ResizeObserver', class {
        constructor(callback: () => void) { resized = callback; }
        observe() {}
        disconnect() { resized = null; }
    });
    const spy = (name: 'offsetWidth' | 'offsetHeight', side: keyof Size) => (
        vi.spyOn(HTMLElement.prototype, name, 'get').mockImplementation(function size(this: HTMLElement) {
            return this === box() ? room[side] : this === sheet() ? map[side] : 0;
        })
    );
    spy('offsetWidth', 'width');
    spy('offsetHeight', 'height');
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(() => room.width);
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(() => room.height);
    vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(() => Math.max(room.width, framed().width));
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(() => Math.max(room.height, framed().height));
    let scrolled = { left: 0, top: 0 };
    const within = (at: number, map: number, room: number) => Math.min(Math.max(0, at), Math.max(0, map - room));
    vi.spyOn(Element.prototype, 'scrollLeft', 'get').mockImplementation(() => within(scrolled.left, framed().width, room.width));
    vi.spyOn(Element.prototype, 'scrollTop', 'get').mockImplementation(() => within(scrolled.top, framed().height, room.height));
    vi.spyOn(Element.prototype, 'scrollLeft', 'set').mockImplementation((left) => { scrolled = { ...scrolled, left }; });
    vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation((top) => { scrolled = { ...scrolled, top }; });
    Element.prototype.scrollBy = function scrollBy(this: Element, by: unknown) {
        const { left = 0, top = 0 } = by as ScrollToOptions;
        this.scrollLeft += left;
        this.scrollTop += top;
    } as typeof Element.prototype.scrollBy;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function rect(this: Element) {
        if (this === box()) return new DOMRect(PAGE.left, PAGE.top, room.width, room.height);
        const left = PAGE.left + Math.max(0, (room.width - framed().width) / 2) - box().scrollLeft + (parseFloat(sheet().style.left) || 0);
        const top = PAGE.top + Math.max(0, (room.height - framed().height) / 2) - box().scrollTop + (parseFloat(sheet().style.top) || 0);
        if (this === sheet()) return new DOMRect(left, top, shown().width, shown().height);
        const { x = '0', y = '0' } = (this as HTMLElement).dataset;
        return new DOMRect(left + Number(x) * scale(), top + Number(y) * scale(), 100 * scale(), 20 * scale());
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const stage = React.createRef<ProjectMapStageHandle>();
    const on = { drawn: vi.fn(), scale: vi.fn(), fitted: vi.fn(), pressEmpty: vi.fn() };
    const { drawn, scale: onScale, fitted, pressEmpty } = on;
    const render = ({ held = false, covered = null as ProjectMapStageProps['covered'] } = {}) => act(() => root.render(
        <ProjectMapStage
            ref={stage}
            stacked={stacked}
            held={held}
            covered={covered}
            onDrawn={drawn}
            onScale={onScale}
            onFitted={fitted}
            onPressEmpty={pressEmpty}
        >
            <div data-testid="map">
                <div role="treeitem" data-testid="card" data-x="1200" data-y="900" />
                <div role="treeitem" data-testid="corner" data-x="880" data-y="765" />
            </div>
        </ProjectMapStage>,
    ));
    render();
    const send = (type: string, at: { x: number; y: number }, extra: Record<string, unknown> = {}, target: Element = box()) => {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: PAGE.left + at.x, clientY: PAGE.top + at.y, button: 0, buttons: 1 });
        for (const [key, value] of Object.entries({ pointerType: 'mouse', pointerId: 1, ...extra })) Object.defineProperty(event, key, { value });
        act(() => { target.dispatchEvent(event); });
        return event;
    };
    return {
        on,
        box,
        sheet,
        scale,
        render,
        stage: stage.current!,
        card: byTestId('card'),
        corner: byTestId('corner'),
        send,
        /** What part of the map, in its own measures, is at this place of the page. */
        under: ({ x, y }: { x: number; y: number }) => {
            const at = sheet().getBoundingClientRect();
            return { x: Math.round((PAGE.left + x - at.left) / scale()), y: Math.round((PAGE.top + y - at.top) / scale()) };
        },
        resize: (next: Partial<Record<'room' | 'map', Size>>) => {
            Object.assign(room, next.room);
            Object.assign(map, next.map);
            act(() => resized?.());
        },
        unmount: () => act(() => root.unmount()),
        isWatched: () => resized !== null,
    };
}

describe('the map on a page with a mouse', () => {
    let page: ReturnType<typeof mountStage>;
    const mount = (...given: Parameters<typeof mountStage>) => {
        page = mountStage(...given);
        return page;
    };
    beforeEach(() => { Element.prototype.setPointerCapture = () => {}; });
    afterEach(() => {
        page.unmount();
        expect(page.isWatched()).toBe(false);
        document.body.replaceChildren();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('shows all of the map, and goes on doing so when the page or the map changes its size', () => {
        const { on, scale, resize } = mount({ width: 1000, height: 900 }, { width: 900, height: 720 });
        expect(scale()).toBe(0.8);
        expect(on.drawn).toHaveBeenLastCalledWith(750, true);
        expect(on.scale).toHaveBeenLastCalledWith(0.8);

        resize({ room: { width: 900, height: 855 } });
        expect(scale()).toBe(0.9);
        expect(on.fitted).toHaveBeenCalled(); // what lies over the map may have to move
        resize({ map: { width: 1200, height: 900 } });
        expect(scale()).toBe(0.75);
    });

    it('says when not all of it can be read at once, and then shows it as wide as the page', () => {
        const { on, scale, stage } = mount({ width: 1000, height: 3000 }, { width: 900, height: 720 });
        expect(on.drawn).toHaveBeenLastCalledWith(750, false);
        expect(scale()).toBe(0.9);
        act(() => stage.fit());
        expect(scale()).toBe(0.24);
    });

    it('zooms around the pointer with Ctrl or ⌘ and the wheel, and leaves the plain wheel to scrolling', () => {
        const { send, scale, under, on } = mount({ width: 1000, height: 900 }, { width: 900, height: 720 });
        const at = { x: 700, y: 500 };
        expect(send('wheel', at, { deltaY: -100, deltaMode: 0 }).defaultPrevented).toBe(false);
        expect(scale()).toBe(0.8);

        for (const key of ['ctrlKey', 'metaKey']) {
            const before = scale();
            // Large enough on both axes to scroll, so that the place can be kept.
            if (key === 'metaKey') for (let i = 0; i < 4; i += 1) send('wheel', at, { ctrlKey: true, deltaY: -100, deltaMode: 0 });
            const there = under(at);
            expect(send('wheel', at, { [key]: true, deltaY: -20, deltaMode: 0 }).defaultPrevented).toBe(true);
            expect(scale()).toBeGreaterThan(before);
            if (key === 'metaKey') expect(under(at)).toEqual(there);
        }
        expect(on.scale).toHaveBeenLastCalledWith(scale());
    });

    it('zooms with two fingers the way Safari tells of them', () => {
        const { send, scale } = mount({ width: 1000, height: 900 }, { width: 900, height: 720 });
        expect(send('gesturestart', { x: 10, y: 10 }, { scale: 1 }).defaultPrevented).toBe(true);
        send('gesturechange', { x: 10, y: 10 }, { scale: 1.5 });
        expect(scale()).toBeCloseTo(1.2);
        send('gesturechange', { x: 10, y: 10 }, { scale: 2 });
        expect(scale()).toBeCloseTo(1.6);
    });

    it('keeps the scale that was chosen by hand until all of the map is asked for', () => {
        const { stage, scale, resize } = mount({ width: 1000, height: 900 }, { width: 900, height: 720 });
        act(() => stage.zoom(true, null));
        expect(scale()).toBe(0.9);
        resize({ room: { width: 500, height: 500 } });
        expect(scale()).toBe(0.9);
        act(() => stage.fit());
        expect(scale()).toBe(0.5);
        resize({ room: { width: 900, height: 720 } });
        expect(scale()).toBe(0.8);
    });

    it('is as it was when it comes back from behind another tab', () => {
        const { stage, scale, resize, on } = mount({ width: 1000, height: 900 }, { width: 900, height: 720 });
        const behind = { room: { width: 0, height: 0 }, map: { width: 0, height: 0 } };
        const inFront = { room: { width: 900, height: 720 }, map: { width: 1000, height: 900 } };
        on.fitted.mockClear();
        resize(behind);
        expect(stage.room()).toBeNull();
        resize(inFront);
        expect(scale()).toBe(0.8);
        act(() => stage.zoom(true, null));
        resize(behind);
        resize(inFront);
        expect(scale()).toBe(0.9);
        expect(on.scale.mock.calls.flat().every((shown) => shown > 0)).toBe(true);
    });

    it('stays as large as it is while something on it is typed', () => {
        const { render, scale, resize } = mount({ width: 1000, height: 900 }, { width: 900, height: 720 });
        render({ held: true });
        resize({ map: { width: 1200, height: 900 } });
        expect(scale()).toBe(0.8);
        render();
        expect(scale()).toBe(0.75);
    });

    it('brings a card into view and says where on the page it is then', () => {
        const { stage, card } = mount({ width: 2000, height: 1800 }, { width: 900, height: 720 });
        const there = stage.reveal(card as never)!;
        expect(there.right).toBeLessThanOrEqual(900);
        expect(there.bottom).toBeLessThanOrEqual(720);
        const { left, top } = card.getBoundingClientRect();
        expect([there.left, there.top].map(Math.round)).toEqual([left - PAGE.left, top - PAGE.top].map(Math.round));
        expect(stage.room()).toEqual({ width: 900, height: 720 });
    });

    it('can be moved out from under what lies over it, and back again', () => {
        // All of it is in view: there is nothing to move until the panel comes.
        const { render, send, sheet, under, stage, corner } = mount({ width: 1000, height: 800 }, { width: 900, height: 720 });
        const middle = { x: 450, y: 360 };
        const drag = (x: number) => {
            send('pointerdown', { x: 450, y: 400 });
            send('pointermove', { x: 450 + x, y: 400 });
            send('pointerup', { x: 450 + x, y: 400 }, { buttons: 0 });
        };
        const there = under(middle);
        drag(-400);
        expect(under(middle)).toEqual(there);

        // The panel lies over it now. Nothing jumps, neither for the panel nor for a card at the edge that is chosen.
        render({ covered: 'right' });
        expect(under(middle)).toEqual(there);
        stage.reveal(corner as never);
        expect(under(middle)).toEqual(there);
        drag(-400);
        const edge = PAGE.left + 900 - 344; // what is left of the page beside the panel
        expect(sheet().getBoundingClientRect().right).toBeCloseTo(edge, 0);
        render({ covered: 'left' });
        expect(sheet().getBoundingClientRect().right).toBeCloseTo(edge, 0);
        drag(800);
        expect(sheet().getBoundingClientRect().left).toBeCloseTo(PAGE.left + 344, 0);

        // Asked for all of the map, it is there again, with the panel still open.
        act(() => stage.fit());
        expect(under(middle)).toEqual(there);
        drag(-400);
        render();
        expect(under(middle)).toEqual(there);

        // A panel below hides what is below.
        render({ covered: 'bottom' });
        send('pointerdown', { x: 450, y: 700 });
        send('pointermove', { x: 450, y: 100 });
        expect(sheet().getBoundingClientRect().bottom).toBeLessThanOrEqual(PAGE.top + 720 * 0.54);
    });

    it('moves the map by its empty ground, which is no press on it', () => {
        const { send, box, on, card } = mount({ width: 2000, height: 1800 }, { width: 900, height: 720 });
        const from = { left: box().scrollLeft, top: box().scrollTop };
        send('pointerdown', { x: 400, y: 400 });
        send('pointermove', { x: 300, y: 350 });
        send('pointerup', { x: 300, y: 350 }, { buttons: 0 });
        send('click', { x: 300, y: 350 });
        expect([box().scrollLeft, box().scrollTop]).toEqual([from.left + 100, from.top + 50]);
        expect(on.pressEmpty).not.toHaveBeenCalled();

        // The next one is a press again, also with a hand that is not quite still.
        send('pointerdown', { x: 300, y: 350 });
        send('pointermove', { x: 302, y: 351 });
        send('pointerup', { x: 302, y: 351 }, { buttons: 0 });
        send('click', { x: 302, y: 351 }, { detail: 1 });
        expect(on.pressEmpty).toHaveBeenCalledTimes(1);

        // The second press of a double one was meant for the card that the first one has moved from there, which keeps the keys.
        const keys = () => document.activeElement;
        card.tabIndex = -1;
        card.focus();
        send('pointerdown', { x: 302, y: 351 });
        card.blur();
        send('click', { x: 302, y: 351 }, { detail: 2 });
        expect(on.pressEmpty).toHaveBeenCalledTimes(1);
        expect(keys()).toBe(card);

        // The keys go on working where they were: pressing the ground takes them away, moving the map does not.
        send('pointerdown', { x: 300, y: 350 });
        card.blur();
        send('pointermove', { x: 302, y: 351 });
        expect(keys()).toBe(document.body);
        send('pointermove', { x: 310, y: 350 });
        expect(keys()).toBe(card);
        send('pointermove', { x: 300, y: 350 });

        // A card is pressed, not dragged, and a button that was let go elsewhere moves nothing.
        send('pointerdown', { x: 300, y: 350 }, {}, card);
        send('pointermove', { x: 100, y: 100 }, {}, card);
        send('pointerdown', { x: 300, y: 350 });
        send('pointermove', { x: 100, y: 100 }, { buttons: 0 });
        expect([box().scrollLeft, box().scrollTop]).toEqual([from.left + 100, from.top + 50]);
    });
});
