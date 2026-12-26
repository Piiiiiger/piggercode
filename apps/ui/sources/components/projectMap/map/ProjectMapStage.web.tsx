import * as React from 'react';

import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';

import { projectMapPanelReach } from '../panel/projectMapPanelPlace';
import type { ProjectMapStageHandle, ProjectMapStageProps } from './projectMapStageTypes';
import {
    distanceIntoView, pinchedScale, READABLE_SCALE, readableScale, spreadScale, steppedScale, wholeScale, type ProjectMapBox,
} from './projectMapViewport';

/** What Safari, and with it the app on a Mac, says of two fingers on a trackpad. */
type PinchEvent = Event & Readonly<{ scale: number; clientX: number; clientY: number }>;

/** A press that moves further than this drags the map. */
const DRAG_FROM_PX = 4;
/** A line of a mouse wheel that counts in lines, as in Firefox. */
const LINE_PX = 16;

const canMove = (stage: Element) => stage.scrollWidth > stage.clientWidth || stage.scrollHeight > stage.clientHeight;
const isOnCard = (target: EventTarget) => (target as Element).closest('[role="treeitem"], [role="button"]') !== null;
/** To what had it before the ground was pressed: only a press that is meant for the ground takes it away. */
const giveFocusBack = (to: Element | null | undefined) => {
    if (to instanceof HTMLElement) to.focus({ preventScroll: true });
};

function placeWithin(card: Element, stage: Element): ProjectMapBox {
    const around = stage.getBoundingClientRect();
    const at = card.getBoundingClientRect();
    return { left: at.left - around.left, right: at.right - around.left, top: at.top - around.top, bottom: at.bottom - around.top };
}

const NO_ROOM = { x: 0, y: 0 } as const;

/** How far of a way to go: not beyond the edges of the map, nor back from where it was moved to by hand. */
const within = (by: number, from: number, first: number, last: number) => (
    Math.min(Math.max(from + by, Math.min(from, first)), Math.max(from, last)) - from
);

/**
 * One box that scrolls both ways: two nested ones, as on a phone, would each take only one direction of a trackpad.
 * The map in it is drawn at its own size and shown at a scale; the frame around it is as large as what is shown, and
 * larger by the room to move the map in.
 */
export const ProjectMapStage = React.forwardRef<ProjectMapStageHandle, ProjectMapStageProps>(function ProjectMapStage(props, ref) {
    const { stacked, onDrawn } = props;
    const box = React.useRef<HTMLDivElement>(null);
    const frame = React.useRef<HTMLDivElement>(null);
    const sheet = React.useRef<HTMLDivElement>(null);
    /** `fit` finds the scale for a page of any size; none once a scale was chosen by hand. */
    const shown = React.useRef<{ scale: number; fit: typeof readableScale | null }>({ scale: 1, fit: readableScale });
    const around = React.useRef<Readonly<{ x: number; y: number }>>(NO_ROOM);
    const drag = React.useRef<{ x: number; y: number; left: number; top: number; moved: boolean; focused: Element | null } | null>(null);
    const reducedMotion = useReducedMotionPreference();
    const latest = React.useRef(props);
    latest.current = props;

    const [view] = React.useState(() => {
        /** None for a list, nor while another tab is in front: then nothing here has a size. */
        const sizes = () => {
            if (!box.current?.offsetWidth || !box.current.offsetHeight || !sheet.current) return null;
            return {
                map: { width: sheet.current.offsetWidth, height: sheet.current.offsetHeight },
                room: { width: box.current.offsetWidth, height: box.current.offsetHeight },
            };
        };
        const show = (scale: number) => {
            const { map } = sizes()!;
            frame.current!.style.width = `${Math.floor(map.width * scale)}px`;
            frame.current!.style.height = `${Math.floor(map.height * scale)}px`;
            sheet.current!.style.transform = `scale(${scale})`;
            box.current!.style.cursor = canMove(box.current!) ? 'grab' : '';
            if (scale === shown.current.scale) return;
            shown.current.scale = scale;
            latest.current.onScale(scale);
        };
        /** The room to move the map in, without the map moving for it. */
        const leaveRoom = (room: Readonly<{ x: number; y: number }>) => {
            if (room.x === around.current.x && room.y === around.current.y) return;
            around.current = room;
            const was = sheet.current!.getBoundingClientRect();
            frame.current!.style.padding = `${room.y}px ${room.x}px`;
            sheet.current!.style.left = `${room.x}px`;
            sheet.current!.style.top = `${room.y}px`;
            const is = sheet.current!.getBoundingClientRect();
            box.current!.scrollLeft += is.left - was.left;
            box.current!.scrollTop += is.top - was.top;
        };
        const fit = () => {
            const now = sizes();
            if (!now) return false;
            const scaleFor = latest.current.held ? null : shown.current.fit;
            leaveRoom(latest.current.covered ? projectMapPanelReach(now.room, latest.current.covered) : NO_ROOM);
            show(scaleFor ? scaleFor(now.map, now.room) : shown.current.scale);
            return true;
        };
        /** Another scale, with the point of the map at this place of the page kept there. */
        const zoomTo = (scale: number, x: number, y: number) => {
            if (!box.current || !sheet.current) return;
            const was = sheet.current.getBoundingClientRect();
            const by = scale / shown.current.scale;
            shown.current.fit = null;
            show(scale);
            const is = sheet.current.getBoundingClientRect();
            box.current.scrollLeft += is.left + (x - was.left) * by - x;
            box.current.scrollTop += is.top + (y - was.top) * by - y;
        };
        /** Scrolls the map, not beyond its edges: the room around it is for moving it by hand. */
        const scrollBy = (x: number, y: number, behavior: ScrollBehavior) => {
            const { scrollLeft, scrollTop, scrollWidth, scrollHeight, clientWidth, clientHeight } = box.current!;
            const left = within(x, scrollLeft, around.current.x, scrollWidth - clientWidth - around.current.x);
            const top = within(y, scrollTop, around.current.y, scrollHeight - clientHeight - around.current.y);
            if (left !== 0 || top !== 0) box.current!.scrollBy({ left, top, behavior });
            return { left, top };
        };
        return { sizes, fit, zoomTo, scrollBy };
    });

    React.useLayoutEffect(() => { view.fit(); });
    React.useLayoutEffect(() => {
        const now = view.sizes();
        if (stacked) onDrawn(0, true);
        else if (now) onDrawn(now.map.width * READABLE_SCALE, wholeScale(now.map, now.room) >= READABLE_SCALE);
    }, [onDrawn, stacked, view]);

    React.useEffect(() => {
        const stage = box.current;
        if (!stage || !sheet.current) return undefined;
        const observer = new ResizeObserver(() => {
            if (view.fit()) latest.current.onFitted();
        });
        observer.observe(stage);
        observer.observe(sheet.current);

        const wheel = (event: WheelEvent) => {
            if (!event.ctrlKey && !event.metaKey) return;
            event.preventDefault();
            const distance = event.deltaMode === 1 ? event.deltaY * LINE_PX : event.deltaY;
            view.zoomTo(pinchedScale(shown.current.scale, distance), event.clientX, event.clientY);
        };
        let begunAt = 1;
        const pinchStart = (event: Event) => {
            event.preventDefault();
            begunAt = shown.current.scale;
        };
        const pinch = (event: Event) => {
            event.preventDefault();
            const { scale, clientX, clientY } = event as PinchEvent;
            view.zoomTo(spreadScale(begunAt, scale), clientX, clientY);
        };
        // React listens to the wheel only passively: it could not keep the browser from zooming the whole page.
        stage.addEventListener('wheel', wheel, { passive: false });
        stage.addEventListener('gesturestart', pinchStart);
        stage.addEventListener('gesturechange', pinch);
        return () => {
            observer.disconnect();
            stage.removeEventListener('wheel', wheel);
            stage.removeEventListener('gesturestart', pinchStart);
            stage.removeEventListener('gesturechange', pinch);
        };
    }, [view]);

    React.useImperativeHandle(ref, () => ({
        reveal: (card) => {
            const stage = box.current;
            if (!stage) return null;
            const at = placeWithin(card as unknown as Element, stage);
            const { left, top } = view.scrollBy(
                distanceIntoView(at.left, at.right - at.left, stage.clientWidth),
                distanceIntoView(at.top, at.bottom - at.top, stage.clientHeight),
                reducedMotion ? 'auto' : 'smooth',
            );
            return { left: at.left - left, right: at.right - left, top: at.top - top, bottom: at.bottom - top };
        },
        centre: (card) => {
            const stage = box.current;
            if (!stage) return;
            const at = placeWithin(card as unknown as Element, stage);
            view.scrollBy((at.left + at.right - stage.clientWidth) / 2, (at.top + at.bottom - stage.clientHeight) / 2, 'auto');
        },
        room: () => view.sizes()?.room ?? null,
        zoom: (larger, around) => {
            if (!box.current) return;
            const at = ((around as unknown as Element | null) ?? box.current).getBoundingClientRect();
            view.zoomTo(steppedScale(shown.current.scale, larger), (at.left + at.right) / 2, (at.top + at.bottom) / 2);
        },
        fit: () => {
            shown.current.fit = wholeScale;
            if (!view.fit()) return;
            const stage = box.current!;
            stage.scrollLeft = (stage.scrollWidth - stage.clientWidth) / 2;
            stage.scrollTop = (stage.scrollHeight - stage.clientHeight) / 2;
        },
    }), [reducedMotion, view]);

    const pressDown = (event: React.PointerEvent<HTMLDivElement>) => {
        const stage = event.currentTarget;
        drag.current = null;
        if (!canMove(stage) || event.pointerType !== 'mouse' || event.button !== 0 || isOnCard(event.target)) return;
        drag.current = {
            x: event.clientX, y: event.clientY, left: stage.scrollLeft, top: stage.scrollTop, moved: false, focused: document.activeElement,
        };
    };
    const pressMove = (event: React.PointerEvent<HTMLDivElement>) => {
        const stage = event.currentTarget;
        const from = drag.current;
        // Without a button down it was let go outside of the window, or belongs to a scroll bar.
        if (!from || (event.buttons & 1) === 0) return;
        const x = event.clientX - from.x;
        const y = event.clientY - from.y;
        if (!from.moved) {
            if (Math.hypot(x, y) < DRAG_FROM_PX) return;
            from.moved = true;
            giveFocusBack(from.focused);
            stage.setPointerCapture(event.pointerId);
            stage.style.cursor = 'grabbing';
        }
        stage.scrollLeft = from.left - x;
        stage.scrollTop = from.top - y;
    };
    const pressDone = (event: React.MouseEvent<HTMLDivElement>) => {
        if (drag.current?.moved || isOnCard(event.target)) return;
        // The second press of a double one was meant for a card that the first one has brought into view.
        if (event.detail > 1) giveFocusBack(drag.current?.focused);
        else props.onPressEmpty();
    };
    return (
        <div
            ref={box}
            data-testid="project-map-stage"
            onPointerDown={pressDown}
            onPointerMove={pressMove}
            onLostPointerCapture={(event) => { event.currentTarget.style.cursor = 'grab'; }}
            onClick={pressDone}
            style={{
                position: 'absolute', inset: 0, overflow: 'auto', display: 'flex', userSelect: 'none', WebkitUserSelect: 'none',
                // Moving the map sideways is no way back to the last page.
                ...(stacked ? null : { overscrollBehavior: 'contain', scrollbarWidth: 'none' }),
            }}
        >
            {stacked ? <div style={{ flex: 1, minWidth: 0 }}>{props.children}</div> : (
                <div ref={frame} style={{ position: 'relative', flex: 'none', boxSizing: 'content-box', margin: 'auto' }}>
                    <div ref={sheet} style={{ position: 'absolute', left: 0, top: 0, width: 'max-content', transformOrigin: '0 0' }}>
                        {props.children}
                    </div>
                </div>
            )}
        </div>
    );
});
