import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

import { SessionListSearchField } from './SessionListSearchField';

vi.mock('@/text', async () => {
    const { installTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return installTextModuleMock({ translate: (key: string) => key })();
});
vi.mock('react-native-unistyles', async () => {
    const { installUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return installUnistylesMock()();
});

afterEach(() => {
    standardCleanup();
});

async function renderField(props: Partial<React.ComponentProps<typeof SessionListSearchField>> = {}) {
    const onQueryChange = vi.fn();
    const onClose = vi.fn();
    const screen = await renderScreen(
        <SessionListSearchField query="" onQueryChange={onQueryChange} onClose={onClose} autoFocus searching={false} noMatch={false} {...props} />,
    );
    return { screen, onQueryChange, onClose };
}

describe('SessionListSearchField', () => {
    it('shows and reports what the user types', async () => {
        const { screen, onQueryChange } = await renderField({ query: 'build' });
        const input = screen.findByTestId('session-list-search-input');

        expect(input?.props.value).toBe('build');
        input?.props.onChangeText('build log');
        expect(onQueryChange).toHaveBeenCalledWith('build log');
    });

    it('closes from its button and with Escape, also while the sessions are still being searched', async () => {
        const { screen, onClose } = await renderField({ query: 'build', searching: true });

        expect(screen.findByTestId('session-list-memory-search-loading-indicator')).not.toBeNull();
        expect(screen.findByTestId('session-list-search-clear')?.props.accessibilityLabel).toBe('common.clearSearch');
        await screen.pressByTestIdAsync('session-list-search-clear');
        expect(onClose).toHaveBeenCalledTimes(1);

        const input = screen.findByTestId('session-list-search-input');
        input?.props.onKeyPress({ nativeEvent: { key: 'a' } });
        expect(onClose).toHaveBeenCalledTimes(1);
        input?.props.onKeyPress({ nativeEvent: { key: 'Escape' } });
        expect(onClose).toHaveBeenCalledTimes(2);
    });

    it('says so when no session matches', async () => {
        const { screen } = await renderField({ query: 'nothing', noMatch: true });
        expect(screen.findByTestId('session-list-search-no-match')).not.toBeNull();
        expect((await renderField({ query: 'build' })).screen.findByTestId('session-list-search-no-match')).toBeNull();
    });
});
