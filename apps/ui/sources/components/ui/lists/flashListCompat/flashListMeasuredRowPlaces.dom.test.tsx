/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FlashListRef } from './FlashListCompat';
import { useFreshRowPlaces } from './useFreshRowPlaces';

/**
 * The installed list itself, with the local patches, laid out as a browser would: the commit guard
 * (`flashListCommitLayoutGuardPatch.test.ts`) must not hold back a row's measured height.
 */
const LIBRARY = '../../../../../node_modules/@shopify/flash-list/dist';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('../../../../../node_modules/@shopify/flash-list/dist/recyclerview/utils/measureLayout.js', async () => (
    vi.importActual('../../../../../node_modules/@shopify/flash-list/dist/recyclerview/utils/measureLayout.web.js')
));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Row = Readonly<{ id: string; type: string; height: number }>;
type ListProps = Readonly<{
    ref?: React.Ref<FlashListRef<Row>>;
    data: readonly Row[];
    renderItem: (info: { item: Row }) => React.ReactElement;
    keyExtractor: (item: Row) => string;
    getItemType: (item: Row) => string;
    extraData?: unknown;
    onCommitLayoutEffect?: () => void;
}>;

const { FlashList } = await import(/* @vite-ignore */ `${LIBRARY}/index.js`) as { FlashList: React.ComponentType<ListProps> };

const row = (id: string, type: string, height: number): Row => ({ id, type, height });
const renderItem = ({ item }: { item: Row }) => <div data-row={item.id} data-height={item.height} />;
const keyExtractor = (item: Row) => item.id;
const getItemType = (item: Row) => item.type;

const threeRows = [row('a', 'folder', 30), row('b', 'folder', 30), row('c', 'folder', 30)];

let measureRow = (height: number) => height;
let container: HTMLElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
    measureRow = (height) => height;
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300);
    // jsdom lays nothing out: a row is as high as its content says, everything else as the list's box.
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function height(this: HTMLElement) {
        const content = this.firstElementChild instanceof HTMLElement ? this.firstElementChild.dataset.height : undefined;
        return content === undefined ? 600 : measureRow(Number(content));
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

/** Shows the rows and waits a moment: once drawn, the list draws itself again a frame later. */
const show = (data: readonly Row[]) => act(async () => {
    root.render(<FlashList data={data} renderItem={renderItem} keyExtractor={keyExtractor} getItemType={getItemType} />);
    await new Promise((resolve) => setTimeout(resolve, 40));
});

/** Where each row stands, and how much room the rows take together. */
function placed() {
    const rows = [...container.querySelectorAll<HTMLElement>('[data-row]')].map((content) => content.parentElement!);
    const tops = rows.map((holder) => [(holder.firstElementChild as HTMLElement).dataset.row, parseFloat(holder.style.top)] as const);
    return { tops: Object.fromEntries(tops), height: parseFloat(rows[0]!.parentElement!.style.height) };
}

describe('the places of measured rows', () => {
    it('moves the rows after one that turns out higher or lower than the list assumed', async () => {
        await show([row('title', 'title', 34), row('home', 'folder', 30), row('loading', 'note', 26)]);
        await show([row('title', 'title', 34), row('home', 'folder', 30), row('code', 'folder', 30), row('downloads', 'folder', 30), row('notes', 'file', 30)]);

        expect(placed()).toEqual({ tops: { title: 0, home: 34, code: 64, downloads: 94, notes: 124 }, height: 154 });
    });

    it('keeps doing so however often the rows change', async () => {
        for (let change = 1; change <= 12; change += 1) {
            await show([row('first', 'title', 30 + change * 2), row('second', 'folder', 30), row('third', 'folder', 30)]);
            expect(placed()).toEqual({ tops: { first: 0, second: 30 + change * 2, third: 60 + change * 2 }, height: 90 + change * 2 });
        }
    });

    it('moves them also when a new look makes every row higher by a single px', async () => {
        function List({ look, height }: Readonly<{ look: string; height: number }>) {
            const listRef = React.useRef<FlashListRef<Row>>(null);
            const data = React.useMemo(() => ['a', 'b', 'c'].map((id) => row(id, 'folder', height)), [height]);
            return (
                <FlashList
                    ref={listRef}
                    data={data}
                    renderItem={renderItem}
                    keyExtractor={keyExtractor}
                    getItemType={getItemType}
                    extraData={useFreshRowPlaces(listRef, look)}
                />
            );
        }
        const showIn = (look: string, height: number) => act(async () => {
            root.render(<List look={look} height={height} />);
            await new Promise((resolve) => setTimeout(resolve, 40));
        });

        await showIn('one', 28);
        expect(placed()).toEqual({ tops: { a: 0, b: 28, c: 56 }, height: 84 });
        await showIn('another', 29);
        expect(placed()).toEqual({ tops: { a: 0, b: 29, c: 58 }, height: 87 });
    });

    it('gives up on rows that measure differently every time instead of redrawing without end', () => {
        let measured = 0;
        measureRow = (height) => height + (measured++ % 2) * 10;
        function Screen() {
            const [draws, drawAgain] = React.useReducer((count: number) => count + 1, 0);
            return (
                <FlashList
                    data={threeRows}
                    renderItem={renderItem}
                    keyExtractor={keyExtractor}
                    getItemType={getItemType}
                    extraData={draws}
                    onCommitLayoutEffect={drawAgain}
                />
            );
        }

        act(() => root.render(<Screen />));

        expect(container.querySelectorAll('[data-row]')).toHaveLength(threeRows.length);
    });
});
