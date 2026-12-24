import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({ layout: 'explorer', mode: 'sessions' as string, setMode: vi.fn() }));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
        useSetting: (name: string) => (name === 'sessionListLayoutV1' ? state.layout : undefined),
        useLocalSettingMutable: () => [state.mode, state.setMode],
    });
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

async function renderButtons(open: ((returnFocus?: () => void) => void) | null) {
    const { SessionListBarButtons } = await import('./SessionListBarButtons');
    const { useSessionListSearchHost } = await import('./sessionListSearchHost');
    function List() {
        useSessionListSearchHost(open);
        return null;
    }
    return renderScreen(<><SessionListBarButtons size="sm" glyphSize={16} /><List /></>);
}

describe('SessionListBarButtons', () => {
    beforeEach(() => {
        state.layout = 'explorer';
        state.mode = 'sessions';
        state.setMode.mockReset();
    });

    it('switches between a folder\'s sessions and its files, and shows which one is on', async () => {
        const screen = await renderButtons(vi.fn());
        const toggle = screen.findByTestId('session-list-files-toggle')!;
        expect(toggle.props.accessibilityState).toMatchObject({ selected: false });
        await screen.pressByTestIdAsync('session-list-files-toggle');
        expect(state.setMode).toHaveBeenLastCalledWith('files');

        state.mode = 'files';
        const again = await renderButtons(vi.fn());
        expect(again.findByTestId('session-list-files-toggle')!.props.accessibilityState).toMatchObject({ selected: true });
        await again.pressByTestIdAsync('session-list-files-toggle');
        expect(state.setMode).toHaveBeenLastCalledWith('sessions');
    });

    it('offers no files where the list has no folders of them', async () => {
        state.layout = 'list';
        const screen = await renderButtons(vi.fn());
        expect(screen.findByTestId('session-list-files-toggle')).toBeNull();
        expect(screen.findByTestId('session-list-search-open')).toBeTruthy();
    });

    it('waits for a list, then opens its search and takes the keyboard back afterwards', async () => {
        const waiting = await renderButtons(null);
        expect(waiting.findByTestId('session-list-search-open')!.props.disabled).toBe(true);
        expect(waiting.findByTestId('session-list-files-toggle')!.props.disabled).toBe(true);

        const open = vi.fn();
        const screen = await renderButtons(open);
        const focus = vi.fn();
        expect(screen.findByTestId('session-list-search-open')!.props.disabled).toBe(false);
        screen.findByTestId('session-list-search-open')!.props.onPress({ currentTarget: { focus } });
        expect(open).toHaveBeenCalledOnce();
        expect(focus).not.toHaveBeenCalled();
        open.mock.calls[0]![0]();
        expect(focus).toHaveBeenCalledOnce();
    });
});
