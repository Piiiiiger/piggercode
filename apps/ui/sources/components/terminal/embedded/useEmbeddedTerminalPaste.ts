import * as React from 'react';

import type { EmbeddedTerminalRendererHandle } from '@/components/sessions/terminal/embeddedTerminalRendererHandle';
import { Modal } from '@/modal';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

/** What a terminal's paste button does: it pastes, or says why there was nothing to see. */
export function useEmbeddedTerminalPaste(
    terminalRef: React.RefObject<Pick<EmbeddedTerminalRendererHandle, 'pasteFromClipboard'> | null>,
): () => void {
    return React.useCallback(() => {
        fireAndForget((async () => {
            const outcome = await terminalRef.current?.pasteFromClipboard();
            if (outcome === 'refused') {
                Modal.alert(t('terminalEmbedded.pasteRefusedTitle'), t('terminalEmbedded.pasteRefusedBody'));
            } else if (outcome === 'empty') {
                Modal.alert(t('terminalEmbedded.pasteEmptyTitle'), t('terminalEmbedded.pasteEmptyBody'));
            }
        })(), { tag: 'useEmbeddedTerminalPaste' });
    }, [terminalRef]);
}
