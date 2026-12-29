import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';
import { getPermissionModeOptionsForAgentType } from '@/sync/domains/permissions/permissionModeOptions';
import { installAgentInputAssetLoader, installAgentInputCommonModuleMocks } from './agentInputTestHelpers';

installAgentInputCommonModuleMocks({
    storage: async (importOriginal) => await importOriginal(),
});

type KeyDownListener = (event: KeyboardEvent) => void;

const listeners = new Set<KeyDownListener>();

/** Presses Alt+Shift+M while the cursor is in a text field, the way a browser reports it on a Mac. */
async function pressModeShortcut(): Promise<Readonly<{ preventDefault: ReturnType<typeof vi.fn> }>> {
    const preventDefault = vi.fn();
    await act(async () => {
        for (const listener of [...listeners]) {
            listener({
                key: 'Â',
                code: 'KeyM',
                altKey: true,
                shiftKey: true,
                ctrlKey: false,
                metaKey: false,
                repeat: false,
                isComposing: false,
                target: { tagName: 'TEXTAREA' } as unknown as EventTarget,
                preventDefault,
                stopPropagation: () => {},
            } as unknown as KeyboardEvent);
        }
    });
    return { preventDefault };
}

async function renderComposer(onPermissionModeChange?: (mode: string) => void) {
    const [{ AgentInput }, { KeyboardShortcutProvider }] = await Promise.all([
        import('./AgentInput'),
        import('@/keyboard/KeyboardShortcutProvider'),
    ]);
    return renderScreen(
        <KeyboardShortcutProvider handlers={{}}>
            <AgentInput
                value="draft"
                onSend={() => {}}
                onChangeText={() => {}}
                placeholder="Message"
                autocompleteKinds={[]}
                autocompleteSuggestions={async () => []}
                agentType="claude"
                permissionMode="default"
                onPermissionModeChange={onPermissionModeChange}
            />
        </KeyboardShortcutProvider>,
    );
}

describe('AgentInput permission mode shortcut', () => {
    beforeEach(() => {
        installAgentInputAssetLoader();
        listeners.clear();
        vi.stubGlobal('window', {
            addEventListener: (type: string, listener: KeyDownListener) => {
                if (type === 'keydown') listeners.add(listener);
            },
            removeEventListener: (type: string, listener: KeyDownListener) => {
                if (type === 'keydown') listeners.delete(listener);
            },
        });
        storage.setState((state) => ({ settings: { ...state.settings, keyboardShortcutsV2Enabled: true } }));
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        storage.setState(storage.getInitialState(), true);
    });

    it('switches to the next mode while the user is writing', async () => {
        const onPermissionModeChange = vi.fn();
        await renderComposer(onPermissionModeChange);

        const { preventDefault } = await pressModeShortcut();

        const [first, second] = getPermissionModeOptionsForAgentType('claude').map((option) => option.value);
        expect(first).toBe('default');
        expect(onPermissionModeChange.mock.calls).toEqual([[second]]);
        // The key must not also write its character into the text.
        expect(preventDefault).toHaveBeenCalledTimes(1);
    });

    it('leaves the key alone where the mode cannot be changed', async () => {
        await renderComposer();

        const { preventDefault } = await pressModeShortcut();

        expect(preventDefault).not.toHaveBeenCalled();
    });
});
