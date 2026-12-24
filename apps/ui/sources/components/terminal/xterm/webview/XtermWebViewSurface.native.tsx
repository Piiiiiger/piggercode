import * as React from 'react';
import { View } from 'react-native';
import { WebView } from 'react-native-webview';
import { useUnistyles } from 'react-native-unistyles';

import type { TerminalPasteOutcome } from '@/components/sessions/terminal/embeddedTerminalRendererHandle';
import { encodeChunkedEnvelope, decodeChunkedEnvelope } from '@/components/ui/webview/bridge/chunkedBridge';
import { readClipboardText } from '@/utils/ui/clipboard';

import { buildXtermTheme } from '../xtermTheme';
import { buildXtermWebViewHtml } from './xtermWebViewHtml';

const XTERM_WEBVIEW_BOOT_RETRY_LIMIT = 1;

function createMessageId(): string {
    return Math.random().toString(36).slice(2);
}

export type XtermWebViewSurfaceHandle = Readonly<{
    write: (data: string) => void;
    clear: () => void;
    reset: () => void;
    focus: () => void;
    pasteFromClipboard: () => Promise<TerminalPasteOutcome>;
}>;

export type XtermWebViewSurfaceProps = Readonly<{
    onInput: (data: string) => void;
    onResize: (cols: number, rows: number) => void;
    onReady: (cols: number, rows: number) => void;
    inputEnabled?: boolean;
    fontSize: number;
    lineHeightPx: number;
    bridgeMaxChunkBytes?: number;
    /** A thin frame around the terminal; not where the terminal is the page. */
    framed?: boolean;
    testID?: string;
}>;

export const XtermWebViewSurface = React.forwardRef<XtermWebViewSurfaceHandle, XtermWebViewSurfaceProps>(
    function XtermWebViewSurface(props, ref) {
        const { theme } = useUnistyles();
        const webViewRef = React.useRef<WebView>(null);
        const readyRef = React.useRef(false);
        const pendingWriteRef = React.useRef('');
        const inputEnabled = props.inputEnabled !== false;
        const inputEnabledRef = React.useRef(inputEnabled);
        inputEnabledRef.current = inputEnabled;
        const maxChunkBytes = typeof props.bridgeMaxChunkBytes === 'number' ? props.bridgeMaxChunkBytes : 64_000;

        const allowCdnFallback = typeof (__DEV__ as any) === 'boolean' ? (__DEV__ as any) : true;

        const xtermTheme = React.useMemo(() => buildXtermTheme(theme.colors), [theme.colors]);
        const fontSizePx = Math.max(8, Math.round(props.fontSize));

        // One start page per WebView. A new theme or font size is sent to the running page: a new page would restart
        // the terminal, with an empty screen, for a change of colors.
        const buildStartPage = () => buildXtermWebViewHtml({
            theme: xtermTheme,
            fontSizePx,
            lineHeightPx: Math.max(10, Math.round(props.lineHeightPx)),
            maxChunkBytes,
            allowCdnFallback,
            inputEnabled,
        });
        const [page, setPage] = React.useState(() => ({ restarts: 0, html: buildStartPage() }));

        const postEnvelope = React.useCallback(
            (envelope: { v: 1; type: string; payload: unknown }) => {
                const messages = encodeChunkedEnvelope({ envelope, maxChunkBytes, messageId: createMessageId() });
                for (const msg of messages) {
                    webViewRef.current?.postMessage(JSON.stringify(msg));
                }
            },
            [maxChunkBytes],
        );

        const flushPendingWrite = React.useCallback(() => {
            if (!readyRef.current) return;
            const pending = pendingWriteRef.current;
            if (!pending) return;
            pendingWriteRef.current = '';
            postEnvelope({ v: 1, type: 'write', payload: { data: pending } });
        }, [postEnvelope]);

        const requestNativeFocus = React.useCallback(() => {
            try {
                webViewRef.current?.requestFocus();
            } catch {
                // Ignore focus command failures; xterm focus is still attempted inside the WebView.
            }
        }, []);

        React.useImperativeHandle(
            ref,
            () => ({
                write: (data: string) => {
                    if (!data) return;
                    pendingWriteRef.current += data;
                    flushPendingWrite();
                },
                clear: () => {
                    pendingWriteRef.current = '';
                    if (!readyRef.current) return;
                    postEnvelope({ v: 1, type: 'clear', payload: {} });
                },
                reset: () => {
                    pendingWriteRef.current = '';
                    if (!readyRef.current) return;
                    postEnvelope({ v: 1, type: 'reset', payload: {} });
                },
                focus: () => {
                    requestNativeFocus();
                    if (!readyRef.current) return;
                    postEnvelope({ v: 1, type: 'focus', payload: {} });
                },
                pasteFromClipboard: async () => {
                    const connected = () => readyRef.current && inputEnabledRef.current;
                    if (!connected()) return 'not_connected';
                    const text = await readClipboardText();
                    if (text === null) return 'refused';
                    if (!text) return 'empty';
                    if (!connected()) return 'not_connected';
                    // xterm pastes it: line ends as a terminal types them, and marked as a paste for a program that asks.
                    postEnvelope({ v: 1, type: 'paste', payload: { data: text } });
                    return 'pasted';
                },
            }),
            [flushPendingWrite, postEnvelope, requestNativeFocus],
        );

        const postColors = React.useCallback(() => {
            postEnvelope({ v: 1, type: 'setTheme', payload: xtermTheme });
        }, [postEnvelope, xtermTheme]);

        const postFont = React.useCallback(() => {
            postEnvelope({
                v: 1,
                type: 'setFontSize',
                payload: {
                    fontSizePx,
                    lineHeight: Math.max(1, Math.min(2.5, props.lineHeightPx / Math.max(1, props.fontSize))),
                },
            });
        }, [fontSizePx, postEnvelope, props.fontSize, props.lineHeightPx]);

        React.useEffect(() => {
            if (readyRef.current) postColors();
        }, [postColors]);

        React.useEffect(() => {
            if (readyRef.current) postFont();
        }, [postFont]);

        React.useEffect(() => {
            if (!readyRef.current) return;
            postEnvelope({
                v: 1,
                type: 'setInputEnabled',
                payload: { inputEnabled },
            });
        }, [inputEnabled, postEnvelope]);

        return (
            <View
                testID={props.testID}
                style={[
                    { flex: 1, minHeight: 0, minWidth: 0, overflow: 'hidden' },
                    props.framed === false ? null : { borderWidth: 1, borderColor: theme.colors.border.default, borderRadius: 10 },
                ]}
            >
                <WebView
                    ref={webViewRef}
                    source={{ html: page.html }}
                    style={{ flex: 1 }}
                    keyboardDisplayRequiresUserAction={false}
                    onMessage={(event) => {
                        const raw = event.nativeEvent.data;
                        let parsed: any = null;
                        try {
                            parsed = JSON.parse(raw);
                        } catch {
                            return;
                        }
                        const decoded = decodeChunkedEnvelope({ message: parsed });
                        if (!decoded) return;

                        if (decoded.type === 'ready') {
                            const payload: any = decoded.payload;
                            const cols = payload && typeof payload.cols === 'number' ? payload.cols : NaN;
                            const rows = payload && typeof payload.rows === 'number' ? payload.rows : NaN;
                            if (!Number.isFinite(cols) || !Number.isFinite(rows) || cols <= 0 || rows <= 0) return;
                            readyRef.current = true;
                            requestNativeFocus();
                            props.onReady(cols, rows);
                            postColors();
                            postFont();
                            postEnvelope({
                                v: 1,
                                type: 'setInputEnabled',
                                payload: { inputEnabled: inputEnabledRef.current },
                            });
                            flushPendingWrite();
                            return;
                        }

                        if (decoded.type === 'resize') {
                            const payload: any = decoded.payload;
                            const cols = payload && typeof payload.cols === 'number' ? payload.cols : NaN;
                            const rows = payload && typeof payload.rows === 'number' ? payload.rows : NaN;
                            if (!Number.isFinite(cols) || !Number.isFinite(rows) || cols <= 0 || rows <= 0) return;
                            props.onResize(cols, rows);
                            return;
                        }

                        if (decoded.type === 'input') {
                            if (!inputEnabledRef.current) return;
                            const payload: any = decoded.payload;
                            const data = payload && typeof payload.data === 'string' ? payload.data : '';
                            if (!data) return;
                            props.onInput(data);
                            return;
                        }

                        if (decoded.type === 'bootError') {
                            readyRef.current = false;
                            if (page.restarts < XTERM_WEBVIEW_BOOT_RETRY_LIMIT) {
                                setPage({ restarts: page.restarts + 1, html: buildStartPage() });
                            }
                            return;
                        }
                    }}
                    key={`xterm-webview-${page.restarts}`}
                />
            </View>
        );
    },
);
