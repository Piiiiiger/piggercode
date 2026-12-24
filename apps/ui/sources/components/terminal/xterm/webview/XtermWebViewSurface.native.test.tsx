import * as React from 'react';
import renderer, { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const postMessageSpy = vi.fn();
const requestFocusSpy = vi.fn();
let lastWebViewProps: any = null;
let webViewRenderCount = 0;

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock(
        {
                            View: 'View',
                        }
    );
});

vi.mock('react-native-webview', () => ({
    WebView: React.forwardRef((props: any, ref: any) => {
        webViewRenderCount += 1;
        lastWebViewProps = props;
        if (ref) {
            ref.current = {
                postMessage: postMessageSpy,
                requestFocus: requestFocusSpy,
            };
        }
        return React.createElement('WebView', props, props.children);
    }),
}));

/** The phone's clipboard is the boundary. */
const clipboard = vi.hoisted(() => ({ read: vi.fn(async (): Promise<string> => '') }));
vi.mock('expo-clipboard', () => ({ getStringAsync: () => clipboard.read() }));

/** The app theme the terminal reads; null is the test theme. */
const appTheme = vi.hoisted(() => ({ current: null as unknown }));

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    const unistyles = await createUnistylesMock();
    return {
        ...unistyles,
        useUnistyles: () => (appTheme.current ? { ...unistyles.useUnistyles(), theme: appTheme.current } : unistyles.useUnistyles()),
    };
});

import { encodeChunkedEnvelope } from '@/components/ui/webview/bridge/chunkedBridge';
import { darkTheme, lightTheme } from '@/theme';

import { buildXtermTheme } from '../xtermTheme';
import { XtermWebViewSurface, type XtermWebViewSurfaceHandle } from './XtermWebViewSurface.native';
import { renderScreen } from '@/dev/testkit';


function emitEnvelope(envelope: any) {
    if (!lastWebViewProps?.onMessage) throw new Error('WebView onMessage missing');
    lastWebViewProps.onMessage({ nativeEvent: { data: JSON.stringify(envelope) } });
}

function findPostedEnvelopeByType(type: string): any {
    for (const call of postMessageSpy.mock.calls) {
        const raw = call?.[0];
        if (typeof raw !== 'string') continue;
        try {
            const parsed = JSON.parse(raw);
            if (parsed && parsed.type === type) return parsed;
        } catch {
            // ignore
        }
    }
    return null;
}

describe('XtermWebViewSurface (native)', () => {
    beforeEach(() => {
        appTheme.current = null;
    });

    it('buffers writes until ready and forwards input/resize', async () => {
        postMessageSpy.mockClear();
        lastWebViewProps = null;
        webViewRenderCount = 0;

        const onInput = vi.fn();
        const onResize = vi.fn();
        const onReady = vi.fn();
        const ref = React.createRef<any>();

        await renderScreen(React.createElement(XtermWebViewSurface, {
                    ref,
                    fontSize: 12,
                    lineHeightPx: 18,
                    onInput,
                    onResize,
                    onReady,
                    bridgeMaxChunkBytes: 64_000,
                }));

        expect(ref.current).toBeTruthy();
        expect(typeof ref.current.write).toBe('function');
        expect(typeof ref.current.clear).toBe('function');

        // Buffer write before terminal is ready.
        ref.current.write('hello');
        expect(findPostedEnvelopeByType('write')).toBeNull();

        // Terminal reports ready; host should flush pending writes.
        emitEnvelope({ v: 1, type: 'ready', payload: { cols: 80, rows: 24 } });
        expect(onReady).toHaveBeenCalledWith(80, 24);

        expect(findPostedEnvelopeByType('write')).toEqual(
            expect.objectContaining({
                v: 1,
                type: 'write',
                payload: { data: 'hello' },
            }),
        );

        emitEnvelope({ v: 1, type: 'resize', payload: { cols: 90, rows: 30 } });
        expect(onResize).toHaveBeenCalledWith(90, 30);

        emitEnvelope({ v: 1, type: 'input', payload: { data: 'ls' } });
        expect(onInput).toHaveBeenCalledWith('ls');
    });

    it('gates terminal input when inputEnabled is false and syncs setInputEnabled to the WebView', async () => {
        postMessageSpy.mockClear();
        lastWebViewProps = null;
        webViewRenderCount = 0;

        const onInput = vi.fn();
        let tree!: renderer.ReactTestRenderer;
        tree = (await renderScreen(React.createElement(XtermWebViewSurface, {
            fontSize: 12,
            lineHeightPx: 18,
            inputEnabled: false,
            onInput,
            onResize: vi.fn(),
            onReady: vi.fn(),
            bridgeMaxChunkBytes: 64_000,
        }))).tree;

        emitEnvelope({ v: 1, type: 'ready', payload: { cols: 80, rows: 24 } });
        emitEnvelope({ v: 1, type: 'input', payload: { data: 'dropped' } });
        expect(onInput).not.toHaveBeenCalled();

        postMessageSpy.mockClear();
        await act(async () => {
            tree.update(React.createElement(XtermWebViewSurface, {
                fontSize: 12,
                lineHeightPx: 18,
                inputEnabled: true,
                onInput,
                onResize: vi.fn(),
                onReady: vi.fn(),
                bridgeMaxChunkBytes: 64_000,
            }));
        });

        expect(findPostedEnvelopeByType('setInputEnabled')).toEqual(
            expect.objectContaining({
                v: 1,
                type: 'setInputEnabled',
                payload: { inputEnabled: true },
            }),
        );
        emitEnvelope({ v: 1, type: 'input', payload: { data: 'accepted' } });
        expect(onInput).toHaveBeenCalledWith('accepted');
    });

    it('opts into native keyboard focus and requests WebView focus for ready and focus transitions', async () => {
        postMessageSpy.mockClear();
        requestFocusSpy.mockClear();
        lastWebViewProps = null;
        webViewRenderCount = 0;

        const onInput = vi.fn();
        const onResize = vi.fn();
        const onReady = vi.fn();
        const ref = React.createRef<any>();

        await renderScreen(React.createElement(XtermWebViewSurface, {
                    ref,
                    fontSize: 12,
                    lineHeightPx: 18,
                    onInput,
                    onResize,
                    onReady,
                    bridgeMaxChunkBytes: 64_000,
                }));

        expect(lastWebViewProps?.keyboardDisplayRequiresUserAction).toBe(false);

        ref.current.focus();
        expect(requestFocusSpy).toHaveBeenCalledTimes(1);
        expect(findPostedEnvelopeByType('focus')).toBeNull();

        emitEnvelope({ v: 1, type: 'ready', payload: { cols: 80, rows: 24 } });
        expect(requestFocusSpy).toHaveBeenCalledTimes(2);
        postMessageSpy.mockClear();
        requestFocusSpy.mockClear();

        ref.current.focus();
        expect(requestFocusSpy).toHaveBeenCalledTimes(1);
        expect(findPostedEnvelopeByType('focus')).toEqual(
            expect.objectContaining({
                v: 1,
                type: 'focus',
            }),
        );
    });

    describe('pasting the phone\'s clipboard', () => {
        async function renderPastable(inputEnabled = true) {
            postMessageSpy.mockClear();
            const ref = React.createRef<XtermWebViewSurfaceHandle>();
            const view = (enabled: boolean) => React.createElement(XtermWebViewSurface, {
                ref, fontSize: 12, lineHeightPx: 18, onInput: vi.fn(), onResize: vi.fn(), onReady: vi.fn(), inputEnabled: enabled,
            });
            const screen = await renderScreen(view(inputEnabled));
            emitEnvelope({ v: 1, type: 'ready', payload: { cols: 80, rows: 24 } });
            return { paste: () => ref.current!.pasteFromClipboard(), setInputEnabled: (enabled: boolean) => act(async () => screen.tree.update(view(enabled))) };
        }

        it('hands the text to the page whole', async () => {
            clipboard.read.mockResolvedValueOnce('  indented\n\tsecond line \n');
            const { paste } = await renderPastable();
            expect(await paste()).toBe('pasted');
            expect(findPostedEnvelopeByType('paste')?.payload).toEqual({ data: '  indented\n\tsecond line \n' });
        });

        it('tells a refusal from an empty clipboard', async () => {
            const { paste } = await renderPastable();
            clipboard.read.mockRejectedValueOnce(new Error('denied'));
            expect(await paste()).toBe('refused');
            clipboard.read.mockResolvedValueOnce('');
            expect(await paste()).toBe('empty');
            expect(findPostedEnvelopeByType('paste')).toBeNull();
        });

        it('sends nothing once the connection dropped while the clipboard was read', async () => {
            let answer: (text: string) => void = () => {};
            clipboard.read.mockReturnValueOnce(new Promise<string>((resolve) => { answer = resolve; }));
            const { paste, setInputEnabled } = await renderPastable();
            const outcome = paste();
            await setInputEnabled(false);
            answer('late');
            expect(await outcome).toBe('not_connected');
            expect(findPostedEnvelopeByType('paste')).toBeNull();
        });
    });

    it('decodes chunked incoming messages', async () => {
        postMessageSpy.mockClear();
        lastWebViewProps = null;
        webViewRenderCount = 0;

        const onInput = vi.fn();
        const onResize = vi.fn();
        const onReady = vi.fn();

        await renderScreen(React.createElement(XtermWebViewSurface, {
                    fontSize: 12,
                    lineHeightPx: 18,
                    onInput,
                    onResize,
                    onReady,
                    bridgeMaxChunkBytes: 1_000,
                }));

        const chunks = encodeChunkedEnvelope({
            envelope: { v: 1, type: 'input', payload: { data: 'chunked' } },
            maxChunkBytes: 30,
            messageId: 'm-input',
        });

        for (const msg of chunks) {
            emitEnvelope(msg);
        }

        expect(onInput).toHaveBeenCalledWith('chunked');
    });

    describe('when the theme or the font size changes', () => {
        const surface = (ref: React.RefObject<any>, props: Partial<React.ComponentProps<typeof XtermWebViewSurface>> = {}) => (
            React.createElement(XtermWebViewSurface, {
                ref,
                fontSize: 12,
                lineHeightPx: 18,
                onInput: vi.fn(),
                onResize: vi.fn(),
                onReady: vi.fn(),
                bridgeMaxChunkBytes: 64_000,
                ...props,
            })
        );

        beforeEach(() => {
            postMessageSpy.mockClear();
            lastWebViewProps = null;
            webViewRenderCount = 0;
        });

        it('recolors the running terminal in place: same page, no new start, and output goes on at once', async () => {
            const ref = React.createRef<any>();
            appTheme.current = lightTheme;
            const { tree } = await renderScreen(surface(ref));
            const startPage = lastWebViewProps.source.html;
            emitEnvelope({ v: 1, type: 'ready', payload: { cols: 80, rows: 24 } });
            postMessageSpy.mockClear();

            appTheme.current = darkTheme;
            await act(async () => {
                tree.update(surface(ref));
            });

            expect(lastWebViewProps.source.html).toBe(startPage);
            expect(findPostedEnvelopeByType('setTheme')?.payload).toEqual(buildXtermTheme(darkTheme.colors));
            ref.current.write('goes on');
            expect(findPostedEnvelopeByType('write')?.payload).toEqual({ data: 'goes on' });
        });

        it('resizes the font of the running terminal in place', async () => {
            const ref = React.createRef<any>();
            const { tree } = await renderScreen(surface(ref));
            const startPage = lastWebViewProps.source.html;
            emitEnvelope({ v: 1, type: 'ready', payload: { cols: 80, rows: 24 } });
            postMessageSpy.mockClear();

            await act(async () => {
                tree.update(surface(ref, { fontSize: 14, lineHeightPx: 21 }));
            });

            expect(lastWebViewProps.source.html).toBe(startPage);
            expect(findPostedEnvelopeByType('setFontSize')?.payload).toEqual({ fontSizePx: 14, lineHeight: 1.5 });
            ref.current.write('goes on');
            expect(findPostedEnvelopeByType('write')?.payload).toEqual({ data: 'goes on' });
        });

        it('sends a change made while the page was still starting once the page is ready', async () => {
            const ref = React.createRef<any>();
            appTheme.current = lightTheme;
            const { tree } = await renderScreen(surface(ref));

            appTheme.current = darkTheme;
            await act(async () => {
                tree.update(surface(ref));
            });
            expect(findPostedEnvelopeByType('setTheme')).toBeNull();

            emitEnvelope({ v: 1, type: 'ready', payload: { cols: 80, rows: 24 } });
            expect(findPostedEnvelopeByType('setTheme')?.payload).toEqual(buildXtermTheme(darkTheme.colors));
        });

        it('starts a page rebuilt after a failed start with the colors of that moment', async () => {
            const ref = React.createRef<any>();
            appTheme.current = lightTheme;
            const { tree } = await renderScreen(surface(ref));

            appTheme.current = darkTheme;
            await act(async () => {
                tree.update(surface(ref));
            });
            await act(async () => {
                emitEnvelope({ v: 1, type: 'bootError', payload: { code: 'terminal_boot_failed' } });
            });

            expect(lastWebViewProps.source.html).toContain(JSON.stringify(buildXtermTheme(darkTheme.colors)));
        });
    });

    it('reloads the WebView once when the embedded terminal reports a boot error', async () => {
        postMessageSpy.mockClear();
        lastWebViewProps = null;
        webViewRenderCount = 0;

        const onInput = vi.fn();
        const onResize = vi.fn();
        const onReady = vi.fn();
        const ref = React.createRef<any>();

        await renderScreen(React.createElement(XtermWebViewSurface, {
            ref,
            fontSize: 12,
            lineHeightPx: 18,
            onInput,
            onResize,
            onReady,
            bridgeMaxChunkBytes: 64_000,
        }));

        const initialRenderCount = webViewRenderCount;
        ref.current.write('queued while booting');
        await act(async () => {
            emitEnvelope({ v: 1, type: 'bootError', payload: { code: 'terminal_boot_failed' } });
        });

        expect(webViewRenderCount).toBeGreaterThan(initialRenderCount);
        expect(onReady).not.toHaveBeenCalled();

        emitEnvelope({ v: 1, type: 'ready', payload: { cols: 80, rows: 24 } });

        expect(onReady).toHaveBeenCalledWith(80, 24);
        expect(findPostedEnvelopeByType('write')).toEqual(
            expect.objectContaining({
                v: 1,
                type: 'write',
                payload: { data: 'queued while booting' },
            }),
        );
    });
});
