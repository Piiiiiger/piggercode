import * as React from 'react';
import { PixelRatio, Platform, View } from 'react-native';

import { resolveCodeEditorFontMetrics } from '@/components/ui/code/editor/codeEditorFontMetrics';
import { useKeyboardHeight } from '@/hooks/ui/useKeyboardHeight';
import { useLocalSetting } from '@/sync/domains/state/storage';
import { XtermWebViewSurface, type XtermWebViewSurfaceHandle } from '@/components/terminal/xterm/webview/XtermWebViewSurface.native';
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

export const EmbeddedTerminalPane = React.memo(function EmbeddedTerminalPaneNative(props: EmbeddedTerminalPaneProps) {
    const uiFontScale = useLocalSetting('uiFontScale');
    const osFontScale = typeof PixelRatio.getFontScale === 'function' ? PixelRatio.getFontScale() : 1;
    const fontMetrics = React.useMemo(() => resolveCodeEditorFontMetrics({ uiFontScale, osFontScale }), [osFontScale, uiFontScale]);
    const keyboardBottomInset = useKeyboardHeight();
    const webViewRef = props.terminalRef as React.MutableRefObject<XtermWebViewSurfaceHandle | null>;

    const inputEnabled = props.controller.status === 'connected';
    const paste = useEmbeddedTerminalPaste(webViewRef);
    const { onInput } = props.controller;
    const pressKey = React.useCallback((data: string) => {
        onInput(data);
        webViewRef.current?.focus();
    }, [onInput, webViewRef]);

    return (
        <EmbeddedTerminalPaneFrame
            title={props.title}
            controller={props.controller}
            onRequestClose={props.onRequestClose}
            onPaste={props.showQuickKeys ? null : paste}
            toolbarActionsStart={props.toolbarActionsStart}
            testIdPrefix={props.testIdPrefix}
            footer={props.showQuickKeys ? (
                <EmbeddedTerminalQuickKeys
                    disabled={!inputEnabled}
                    onKey={pressKey}
                    onPaste={paste}
                    testIdPrefix={props.testIdPrefix}
                />
            ) : null}
            keyboardBottomInset={keyboardBottomInset}
            bottomInset={props.bottomInset}
            platformOS={Platform.OS === 'android' ? 'android' : 'ios'}
            surface={(
                <View style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
                    <XtermWebViewSurface
                        ref={webViewRef}
                        testID={props.testIdPrefix ? `${props.testIdPrefix}-xterm` : undefined}
                        fontSize={fontMetrics.fontSize}
                        lineHeightPx={fontMetrics.lineHeight}
                        inputEnabled={inputEnabled}
                        framed={props.title !== undefined}
                        onInput={onInput}
                        onResize={props.controller.onResize}
                        onReady={props.controller.onReady}
                    />
                </View>
            )}
        />
    );
});

export default EmbeddedTerminalPane;
