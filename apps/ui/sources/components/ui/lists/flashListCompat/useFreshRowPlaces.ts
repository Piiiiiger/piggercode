import * as React from 'react';

import type { FlashListRef } from './FlashListCompat';

/**
 * Has the list place its rows anew when `rowLook` changes, with which every row gets another height: the list takes a row
 * that is now 1 px higher or lower for one of the same height, and leaves the next ones where they were. Returns a value
 * for the list's `extraData`, with which it draws itself again for that.
 */
export function useFreshRowPlaces(
    listRef: React.RefObject<Pick<FlashListRef<unknown>, 'clearLayoutCacheOnUpdate'> | null>,
    rowLook: unknown,
): number {
    const placedLookRef = React.useRef(rowLook);
    const [draw, drawAgain] = React.useReducer((count: number) => count + 1, 0);
    React.useLayoutEffect(() => {
        if (placedLookRef.current === rowLook) return;
        placedLookRef.current = rowLook;
        listRef.current?.clearLayoutCacheOnUpdate?.();
        drawAgain();
    }, [listRef, rowLook]);
    return draw;
}
