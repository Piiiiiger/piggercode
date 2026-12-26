/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createProjectMapTestMachine } from '../projectMapTestHelpers';

const boundary = vi.hoisted(() => ({ rpc: null as null | ((request: unknown) => Promise<unknown>) }));
vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: (request: unknown) => boundary.rpc!(request),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { ProjectMapPanel } = await import('./ProjectMapPanel');
const { ProjectMapProvider } = await import('../projectMapContext');
const { createProjectMapController } = await import('../projectMapController');

const FILE = '/w/app/.piggercode/project-map.md';
const MAP = '# Shop\n\n- Pages `src/pages`：what people see\n';
const byTestId = (testID: string) => document.querySelector<HTMLElement>(`[data-testid="${testID}"]`)!;

describe('the panel in a browser', () => {
    const onClose = vi.fn();
    let unmount: () => Promise<void>;
    beforeEach(async () => {
        onClose.mockClear();
        boundary.rpc = createProjectMapTestMachine({ files: { [FILE]: MAP } }).rpc as never;
        vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
        const controller = createProjectMapController({ serverId: 's1', machineId: 'm1', folder: '/w/app' });
        await controller.open();
        controller.select(controller.store.getState().doc.root.children[0]!.id);
        vi.useFakeTimers();
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const nothing = () => {};
        act(() => root.render(
            <ProjectMapProvider value={controller}>
                <ProjectMapPanel stacked={false} leftOut={new Set()} onToggleLeftOut={nothing} onClose={onClose} onOpenSession={nothing} />
            </ProjectMapProvider>,
        ));
        unmount = async () => {
            act(() => root.unmount());
            vi.useRealTimers();
            await controller.close();
        };
    });
    afterEach(async () => {
        await unmount();
        document.body.replaceChildren();
        vi.unstubAllGlobals();
    });

    it('is closed by Escape from each of its fields and buttons, unless an input method has the key', () => {
        const press = (testID: string, extra: KeyboardEventInit = {}) => {
            const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...extra });
            act(() => { byTestId(testID).dispatchEvent(event); });
            return event.defaultPrevented;
        };
        const places = ['name', 'about', 'path', 'note'].map((field) => `project-map-field-${field}`).concat('project-map-panel-close');
        for (const [index, place] of places.entries()) {
            expect(press(place), place).toBe(true);
            expect(onClose, place).toHaveBeenCalledTimes(index + 1);
        }
        onClose.mockClear();
        for (const place of places) {
            expect(press(place, { isComposing: true }), place).toBe(false);
            expect(press(place, { key: 'a' }), place).toBe(false);
        }
        expect(onClose).not.toHaveBeenCalled();
    });

    it('is not there for the second press of a double one that opened it', () => {
        const takesPresses = () => getComputedStyle(byTestId('project-map-panel')).pointerEvents !== 'none';
        expect(takesPresses()).toBe(false);
        act(() => { vi.advanceTimersByTime(400); });
        expect(takesPresses()).toBe(true);
    });
});
