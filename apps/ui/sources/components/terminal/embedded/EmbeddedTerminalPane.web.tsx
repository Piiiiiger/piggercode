import * as React from 'react';

import { resolveCodeEditorFontMetrics } from '@/components/ui/code/editor/codeEditorFontMetrics';
import { useLocalSetting } from '@/sync/domains/state/storage';
import { TERMINAL_WHEEL_SPEED_LINES } from '@/sync/domains/settings/registry/local/terminalWheelSpeedSetting';
import { XtermTerminalView, type XtermTerminalHandle } from '@/components/terminal/xterm/XtermTerminalView.web';
import type { EmbeddedTerminalRendererHandle } from '@/components/sessions/terminal/embeddedTerminalRendererHandle';
import { EmbeddedTerminalPaneFrame } from './EmbeddedTerminalPaneFrame';
import { EmbeddedTerminalQuickKeys } from './EmbeddedTerminalQuickKeys';
import type { EmbeddedTerminalPaneController } from './types';
import { useEmbeddedTerminalPaste } from './useEmbeddedTerminalPaste';

export type EmbeddedTerminalPaneProps = Readonly<{
    /** Names the terminal in its own toolbar. Without it the terminal is the page: no toolbar, no frame. */
    title?: string;
    controller: EmbeddedTerminalPaneController;
    terminalRef: React.MutableRefObject<EmbeddedTerminalRendererHandle | null>;
    onRequestClose?: (() => void) | null;
    toolbarActionsStart?: React.ReactNode;
    testIdPrefix?: string | null;
    showQuickKeys?: boolean;
    /** What covers the bottom of the pane while no keyboard does: a phone's tab bar, or its gesture area. */
    bottomInset?: number;
}>;

export const EmbeddedTerminalPane = React.memo(function EmbeddedTerminalPaneWeb(props: EmbeddedTerminalPaneProps) {
    const uiFontScale = useLocalSetting('uiFontScale');
    const terminalWheelSpeed = useLocalSetting('terminalWheelSpeed');
    const fontMetrics = React.useMemo(() => resolveCodeEditorFontMetrics({ uiFontScale }), [uiFontScale]);
    const xtermRef = props.terminalRef as React.MutableRefObject<XtermTerminalHandle | null>;
    const inputEnabled = props.controller.status === 'connected';
    const paste = useEmbeddedTerminalPaste(xtermRef);

    return (
        <EmbeddedTerminalPaneFrame
            title={props.title}
            controller={props.controller}
            onRequestClose={props.onRequestClose}
            toolbarActionsStart={props.toolbarActionsStart}
            testIdPrefix={props.testIdPrefix}
            bottomInset={props.bottomInset}
            platformOS="web"
            footer={props.showQuickKeys ? (
                <EmbeddedTerminalQuickKeys
                    disabled={!inputEnabled}
                    onKey={props.controller.onInput}
                    onPaste={paste}
                    testIdPrefix={props.testIdPrefix}
                />
            ) : null}
            surface={(
                <XtermTerminalView
                    testID={props.testIdPrefix ? `${props.testIdPrefix}-xterm` : undefined}
                    ref={xtermRef}
                    fontSize={fontMetrics.fontSize}
                    wheelSpeed={TERMINAL_WHEEL_SPEED_LINES[terminalWheelSpeed]}
                    onInput={props.controller.onInput}
                    onResize={props.controller.onResize}
                    onReady={props.controller.onReady}
                    onPasteImages={props.controller.onPasteImages}
                    inputEnabled={inputEnabled}
                />
            )}
        />
    );
});

export default EmbeddedTerminalPane;
