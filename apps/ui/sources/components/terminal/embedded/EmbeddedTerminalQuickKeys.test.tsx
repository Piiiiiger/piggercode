import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

import { installEmbeddedTerminalPaneCommonModuleMocks } from './embeddedTerminalPaneTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

installEmbeddedTerminalPaneCommonModuleMocks();

import { EmbeddedTerminalQuickKeys } from './EmbeddedTerminalQuickKeys';

const onKey = vi.fn();
const onPaste = vi.fn();

function renderKeys(disabled = false) {
    return renderScreen(<EmbeddedTerminalQuickKeys disabled={disabled} onKey={onKey} onPaste={onPaste} testIdPrefix="t" />);
}

describe('EmbeddedTerminalQuickKeys', () => {
    beforeEach(() => {
        onKey.mockReset();
        onPaste.mockReset();
    });

    it('sends what each key means to a terminal', async () => {
        const screen = await renderKeys();
        for (const key of ['escape', 'ctrl-c', 'ctrl-d', 'enter']) {
            await screen.pressByTestIdAsync(`t-key-${key}`);
        }
        expect(onKey.mock.calls.map(([data]) => data)).toEqual(['\u001b', '\u0003', '\u0004', '\r']);
        expect(onPaste).not.toHaveBeenCalled();
    });

    it('pastes through the terminal instead of sending text itself', async () => {
        const screen = await renderKeys();
        await screen.pressByTestIdAsync('t-key-paste');
        expect(onPaste).toHaveBeenCalledOnce();
        expect(onKey).not.toHaveBeenCalled();
    });

    it('does nothing while the terminal is not connected', async () => {
        const screen = await renderKeys(true);
        for (const key of ['escape', 'paste']) {
            const button = screen.root.findAllByType('Pressable' as never).find((node) => node.props.testID === `t-key-${key}`)!;
            expect(button.props.disabled).toBe(true);
            expect(button.props.onPress).toBeUndefined();
        }
    });

    it('leaves the focus in the terminal, so the keyboard of a phone\'s browser stays as it is', async () => {
        const screen = await renderKeys();
        const preventDefault = vi.fn();
        screen.root.findAllByType('Pressable' as never).find((node) => node.props.testID === 't-key-ctrl-c')!.props.onMouseDown({ preventDefault });
        expect(preventDefault).toHaveBeenCalledOnce();
    });
});
