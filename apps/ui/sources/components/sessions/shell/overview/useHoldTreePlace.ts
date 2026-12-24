import * as React from 'react';
import { Platform, type View } from 'react-native';

function findScroller(element: HTMLElement): HTMLElement | null {
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        const { overflowY } = getComputedStyle(parent);
        if (overflowY === 'auto' || overflowY === 'scroll') return parent;
    }
    return null;
}

/**
 * The groups above the folder tree grow and shrink as sessions start, finish and ask, which would move the tree
 * under someone reading it. While the groups are scrolled out of sight, the tree keeps its place on the screen; in
 * sight, they push it as the rows of any list do.
 * For the sidebar, which stays open all day: a phone shows the list only while it is the page.
 */
export function useHoldTreePlace(groupsRef: React.RefObject<View | null>): void {
    React.useLayoutEffect(() => {
        if (Platform.OS !== 'web') return;
        // On the web a view's ref is its element.
        const groups = groupsRef.current as unknown as HTMLElement | null;
        const scroller = groups && findScroller(groups);
        if (!groups || !scroller) return;

        /** How far the list is scrolled past the groups; below zero while they are in sight. */
        const readPast = () => scroller.getBoundingClientRect().top - groups.getBoundingClientRect().bottom;
        let past = readPast();
        const handleScroll = () => { past = readPast(); };
        // Runs after the layout and before it is painted. What is put right is the place, not the size that
        // changed, so a browser that holds it by itself has nothing added.
        const observer = new ResizeObserver(() => {
            if (scroller.clientHeight === 0) return;
            const now = readPast();
            // At its start the list is not past anything, also while it has no groups yet.
            if (scroller.scrollTop > 0 && past >= 0) scroller.scrollTop += past - now;
            else past = now;
        });
        observer.observe(groups);
        scroller.addEventListener('scroll', handleScroll, { passive: true });
        return () => {
            observer.disconnect();
            scroller.removeEventListener('scroll', handleScroll);
        };
    }, [groupsRef]);
}
