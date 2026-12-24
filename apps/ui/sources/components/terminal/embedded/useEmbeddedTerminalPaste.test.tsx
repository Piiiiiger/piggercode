import { beforeEach, describe, expect, it, vi } from 'vitest';

import { flushHookEffects, renderHook } from '@/dev/testkit';
import type { TerminalPasteOutcome } from '@/components/sessions/terminal/embeddedTerminalRendererHandle';

import { installEmbeddedTerminalPaneCommonModuleMocks } from './embeddedTerminalPaneTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const alert = vi.hoisted(() => vi.fn());

installEmbeddedTerminalPaneCommonModuleMocks();
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: { alert } }).module;
});

import { useEmbeddedTerminalPaste } from './useEmbeddedTerminalPaste';

async function pasteWith(outcome: TerminalPasteOutcome) {
    const pasteFromClipboard = vi.fn(async () => outcome);
    const hook = await renderHook(() => useEmbeddedTerminalPaste({ current: { pasteFromClipboard } }));
    hook.getCurrent()();
    await flushHookEffects();
    expect(pasteFromClipboard).toHaveBeenCalledOnce();
}

describe('useEmbeddedTerminalPaste', () => {
    beforeEach(() => {
        alert.mockReset();
    });

    it('says that the clipboard could not be read, and what to do', async () => {
        await pasteWith('refused');
        expect(alert).toHaveBeenCalledExactlyOnceWith('terminalEmbedded.pasteRefusedTitle', 'terminalEmbedded.pasteRefusedBody');
    });

    it('says that there was nothing to paste', async () => {
        await pasteWith('empty');
        expect(alert).toHaveBeenCalledExactlyOnceWith('terminalEmbedded.pasteEmptyTitle', 'terminalEmbedded.pasteEmptyBody');
    });

    it('keeps quiet when the text is in the terminal, or the terminal itself shows it is not connected', async () => {
        await pasteWith('pasted');
        await pasteWith('not_connected');
        expect(alert).not.toHaveBeenCalled();
    });
});
