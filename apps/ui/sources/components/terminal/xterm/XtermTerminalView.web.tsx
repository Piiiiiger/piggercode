import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal } from '@xterm/xterm';

import '@xterm/xterm/css/xterm.css';

import type { TerminalPasteOutcome } from '@/components/sessions/terminal/embeddedTerminalRendererHandle';
import { resolveKeyboardPlatform } from '@/keyboard/runtime';

import { createWebKitImeInput } from './webkitImeInput';
import { createXtermWheelTurnReporter } from './wheelTurns';
import { TERMINAL_WEB_FONT_STACK } from '@/constants/Typography';
import { buildXtermTheme } from './xtermTheme';
import { useThemeSkin } from '@/theme/skins/ThemeSkinContext';

export type XtermTerminalHandle = Readonly<{
    write: (data: string) => void;
    /** Erases the screen and scrollback; the program's modes (mouse, paste) stay as it set them. */
    clear: () => void;
    /** Starts a new stream on a terminal as fresh as a new view's: screen, scrollback and modes. */
    reset: () => void;
    focus: () => void;
    pasteFromClipboard: () => Promise<TerminalPasteOutcome>;
    hasSelection: () => boolean;
    getSelectionText: () => string;
}>;

export type XtermTerminalViewProps = Readonly<{
    onInput: (data: string) => void;
    onResize: (cols: number, rows: number) => void;
    onReady: (cols: number, rows: number) => void;
    /**
     * Uploads pasted images to the terminal's machine and answers the path of each upload. The paths are
     * then pasted like dropped files, which Claude Code and Codex attach as images. Without it, an image on
     * the clipboard is not handed to the terminal.
     */
    onPasteImages?: (images: readonly File[]) => Promise<readonly string[]>;
    /** False while the terminal is not connected: typing or pasting then would be lost, so the terminal takes none. */
    inputEnabled?: boolean;
    fontSize: number;
    /** Lines scrolled per line the mouse wheel or trackpad moved (the terminal wheel speed setting); default 1. */
    wheelSpeed?: number;
    testID?: string;
}>;

const OUTPUT_PREVIEW_MAX_CHARS = 4096;

/**
 * The text a program copies through the terminal (OSC 52, `ESC ] 52 ; <targets> ; <base64> BEL`), as tmux sends
 * when its mouse selection ends. A query (`?`) is never answered, so no program reads this computer's clipboard.
 */
function readOsc52CopiedText(data: string): string | null {
    const separator = data.indexOf(';');
    if (separator < 0) return null;
    const payload = data.slice(separator + 1).trim();
    if (payload.length === 0 || payload === '?') return null;
    try {
        const bytes = Uint8Array.from(atob(payload), (char) => char.charCodeAt(0));
        const text = new TextDecoder().decode(bytes);
        return text.length > 0 ? text : null;
    } catch {
        return null;
    }
}

/**
 * Puts text on this computer's clipboard; false when the browser refuses (WebKit allows it only during a key press or
 * a click). No hidden-textarea fallback: selecting one would take the keyboard away from the terminal.
 */
async function writeClipboardText(text: string): Promise<boolean> {
    const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    if (!clipboard || typeof clipboard.writeText !== 'function') return false;
    try {
        await clipboard.writeText(text);
        return true;
    } catch {
        return false;
    }
}

/** The image files on a paste's clipboard: a screenshot, or copied image files. */
function readClipboardImages(data: DataTransfer | null | undefined): File[] {
    const images: File[] = [];
    for (const item of Array.from(data?.items ?? [])) {
        if (item.kind !== 'file' || !item.type.startsWith('image/')) continue;
        const file = item.getAsFile();
        if (file) images.push(file);
    }
    return images;
}

/**
 * The clipboard read on request, for a paste button or a paste key that brings no paste event of its own.
 * Text only when the browser does not allow reading images; null when it allows neither.
 */
async function readClipboardContents(): Promise<Readonly<{ images: File[]; text: string }> | null> {
    const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    if (!clipboard) return null;
    if (typeof clipboard.read === 'function') {
        try {
            const images: File[] = [];
            let text = '';
            for (const item of await clipboard.read()) {
                const imageType = item.types.find((type) => type.startsWith('image/'));
                if (imageType) {
                    images.push(new File([await item.getType(imageType)], 'image', { type: imageType }));
                } else if (!text && item.types.includes('text/plain')) {
                    text = await (await item.getType('text/plain')).text();
                }
            }
            return { images, text };
        } catch {
            // Reading everything was refused; text may still be allowed.
        }
    }
    if (typeof clipboard.readText !== 'function') return null;
    try {
        return { images: [], text: await clipboard.readText() };
    } catch {
        return null;
    }
}

/**
 * A path as a terminal types a dropped file: every character a shell reads specially is escaped, so a
 * shell, Claude Code and Codex all read it as one path. Letters outside ASCII stay as they are.
 */
function typedPath(path: string): string {
    return path.replace(/[^A-Za-z0-9_\-.,:/@%+=\u0080-\uffff]/g, (char) => `\\${char}`);
}

function disposeTerminalAfterPendingViewportSync(term: Terminal): void {
    if (typeof window === 'undefined') {
        term.dispose();
        return;
    }

    // xterm 5.5 queues an untracked Viewport.syncScrollArea timer during open.
    // Keep this boundary delay until xterm cancels that timer during disposal.
    window.setTimeout(() => term.dispose(), 0);
}

export const XtermTerminalView = React.forwardRef<XtermTerminalHandle, XtermTerminalViewProps>(function XtermTerminalView(
    props,
    ref,
) {
    const { theme } = useUnistyles();
    const containerRef = React.useRef<HTMLDivElement | null>(null);
    const terminalRef = React.useRef<Terminal | null>(null);
    const fitAddonRef = React.useRef<FitAddon | null>(null);
    const resizeTimeoutRef = React.useRef<number | null>(null);
    const didReportReadyRef = React.useRef(false);
    const lastReportedSizeRef = React.useRef<{ cols: number; rows: number } | null>(null);

    const onInputRef = React.useRef(props.onInput);
    const onResizeRef = React.useRef(props.onResize);
    const onReadyRef = React.useRef(props.onReady);
    const onPasteImagesRef = React.useRef(props.onPasteImages);
    const inputEnabledRef = React.useRef(props.inputEnabled !== false);
    const initialFontSizeRef = React.useRef(props.fontSize);
    const lineHeight = useThemeSkin().terminal?.lineHeight ?? 1;
    const initialLineHeightRef = React.useRef(lineHeight);
    const xtermTheme = React.useMemo(() => buildXtermTheme(theme.colors), [theme.colors]);
    const initialXtermThemeRef = React.useRef(xtermTheme);
    const wheelSpeed = props.wheelSpeed ?? 1;
    const wheelSpeedRef = React.useRef(wheelSpeed);
    wheelSpeedRef.current = wheelSpeed;
    initialFontSizeRef.current = props.fontSize;
    initialLineHeightRef.current = lineHeight;
    initialXtermThemeRef.current = xtermTheme;
    onInputRef.current = props.onInput;
    onResizeRef.current = props.onResize;
    onReadyRef.current = props.onReady;
    onPasteImagesRef.current = props.onPasteImages;
    inputEnabledRef.current = props.inputEnabled !== false;

    const pendingWriteRef = React.useRef('');
    const writeRafRef = React.useRef<number | null>(null);
    const writeTimerRef = React.useRef<number | null>(null);
    const previewRafRef = React.useRef<number | null>(null);
    const previewTimerRef = React.useRef<number | null>(null);
    const writeMicrotaskPendingRef = React.useRef(false);
    const writeGenerationRef = React.useRef(0);
    const isWritingRef = React.useRef(false);

    const outputPreviewRef = React.useRef('');
    const outputPreviewDirtyRef = React.useRef(false);

    const resetWriteState = React.useCallback(() => {
        writeGenerationRef.current += 1;
        pendingWriteRef.current = '';
        writeMicrotaskPendingRef.current = false;
        outputPreviewRef.current = '';
        outputPreviewDirtyRef.current = false;
        if (containerRef.current) {
            containerRef.current.removeAttribute('data-happier-terminal-text');
        }
        if (writeRafRef.current !== null && typeof window !== 'undefined') {
            window.cancelAnimationFrame(writeRafRef.current);
        }
        if (writeTimerRef.current !== null && typeof window !== 'undefined') {
            window.clearTimeout(writeTimerRef.current);
        }
        if (previewRafRef.current !== null && typeof window !== 'undefined') {
            window.cancelAnimationFrame(previewRafRef.current);
        }
        if (previewTimerRef.current !== null && typeof window !== 'undefined') {
            window.clearTimeout(previewTimerRef.current);
        }
        writeRafRef.current = null;
        writeTimerRef.current = null;
        previewRafRef.current = null;
        previewTimerRef.current = null;
        isWritingRef.current = false;
    }, []);

    const applyOutputPreviewAttribute = React.useCallback(() => {
        if (!outputPreviewDirtyRef.current) {
            return;
        }
        const container = containerRef.current;
        if (!container) {
            return;
        }
        outputPreviewDirtyRef.current = false;
        container.setAttribute('data-happier-terminal-text', outputPreviewRef.current);
    }, []);

    const schedulePreviewFlush = React.useCallback(() => {
        if (previewRafRef.current !== null || previewTimerRef.current !== null) {
            return;
        }
        if (typeof window !== 'undefined') {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
                previewTimerRef.current = window.setTimeout(() => {
                    previewTimerRef.current = null;
                    applyOutputPreviewAttribute();
                }, 64);
            } else {
                previewRafRef.current = window.requestAnimationFrame(() => {
                    previewRafRef.current = null;
                    applyOutputPreviewAttribute();
                });
            }
        } else {
            applyOutputPreviewAttribute();
        }
    }, [applyOutputPreviewAttribute]);

    const flushWritesRef = React.useRef<() => void>(() => {});

    const scheduleFlushWrites = React.useCallback(() => {
        if (writeRafRef.current !== null || writeTimerRef.current !== null) {
            return;
        }
        const runFlush = () => {
            applyOutputPreviewAttribute();
            flushWritesRef.current();
        };
        if (typeof window !== 'undefined') {
            // Browsers pause requestAnimationFrame in hidden tabs; draining on a light timer keeps
            // pendingWriteRef from accumulating megabytes of unparsed output while the tab is hidden.
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
                writeTimerRef.current = window.setTimeout(() => {
                    writeTimerRef.current = null;
                    runFlush();
                }, 64);
            } else {
                writeRafRef.current = window.requestAnimationFrame(() => {
                    writeRafRef.current = null;
                    runFlush();
                });
            }
        } else {
            runFlush();
        }
    }, [applyOutputPreviewAttribute]);

    const flushWrites = React.useCallback(() => {
        if (isWritingRef.current) {
            return;
        }
        const term = terminalRef.current;
        if (!term) {
            return;
        }
        if (!pendingWriteRef.current) {
            return;
        }

        const chunk = pendingWriteRef.current;
        const generation = writeGenerationRef.current;
        pendingWriteRef.current = '';

        isWritingRef.current = true;
        term.write(chunk, () => {
            if (writeGenerationRef.current !== generation) {
                return;
            }
            isWritingRef.current = false;
            if (!pendingWriteRef.current) {
                return;
            }
            scheduleFlushWrites();
        });
    }, [scheduleFlushWrites]);
    flushWritesRef.current = flushWrites;

    const enqueueWrite = React.useCallback((data: string) => {
        if (!data) {
            return;
        }
        pendingWriteRef.current += data;
        const nextPreview = outputPreviewRef.current + data;
        if (nextPreview.length > OUTPUT_PREVIEW_MAX_CHARS) {
            let previewStart = nextPreview.length - OUTPUT_PREVIEW_MAX_CHARS;
            const firstUnit = nextPreview.charCodeAt(previewStart);
            if (firstUnit >= 0xdc00 && firstUnit <= 0xdfff) {
                previewStart += 1;
            }
            outputPreviewRef.current = nextPreview.slice(previewStart);
        } else {
            outputPreviewRef.current = nextPreview;
        }
        outputPreviewDirtyRef.current = true;
        schedulePreviewFlush();

        if (!isWritingRef.current && terminalRef.current !== null) {
            if (!writeMicrotaskPendingRef.current) {
                writeMicrotaskPendingRef.current = true;
                const scheduledGeneration = writeGenerationRef.current;
                queueMicrotask(() => {
                    if (writeGenerationRef.current !== scheduledGeneration) {
                        return;
                    }
                    writeMicrotaskPendingRef.current = false;
                    flushWritesRef.current();
                });
            }
            return;
        }
        scheduleFlushWrites();
    }, [scheduleFlushWrites, schedulePreviewFlush]);

    // Pasted images go to the machine first; their paths then go in as pastes, one per image.
    const pasteImages = React.useCallback(async (images: readonly File[]) => {
        const upload = onPasteImagesRef.current;
        if (!upload || images.length === 0 || !inputEnabledRef.current) return;
        const paths = await upload(images);
        const term = terminalRef.current;
        if (!term || !inputEnabledRef.current) return;
        for (const path of paths) {
            term.paste(typedPath(path));
        }
    }, []);

    const pasteFromClipboard = React.useCallback(async (): Promise<TerminalPasteOutcome> => {
        if (!inputEnabledRef.current) return 'not_connected';
        const contents = await readClipboardContents();
        if (!contents) return 'refused';
        const hasImages = contents.images.length > 0 && onPasteImagesRef.current !== undefined;
        if (!hasImages && !contents.text) return 'empty';
        if (hasImages) {
            await pasteImages(contents.images);
        } else if (inputEnabledRef.current) {
            terminalRef.current?.paste(contents.text);
        }
        // Reading and uploading take a while: a connection lost meanwhile took nothing.
        return inputEnabledRef.current && terminalRef.current ? 'pasted' : 'not_connected';
    }, [pasteImages]);

    const reportSize = React.useCallback((cols: number, rows: number, kind: 'ready' | 'resize') => {
        const previous = lastReportedSizeRef.current;
        if (!previous || previous.cols !== cols || previous.rows !== rows) {
            lastReportedSizeRef.current = { cols, rows };
            onResizeRef.current(cols, rows);
        }
        if (kind === 'ready' && !didReportReadyRef.current) {
            didReportReadyRef.current = true;
            onReadyRef.current(cols, rows);
        }
    }, []);

    const fitTerminal = React.useCallback((kind: 'ready' | 'resize') => {
        const fitAddon = fitAddonRef.current;
        const term = terminalRef.current;
        const container = containerRef.current;
        if (!fitAddon || !term || !container) {
            return;
        }

        const rect = container.getBoundingClientRect();
        if (rect.width < 24 || rect.height < 24) {
            return;
        }

        try {
            fitAddon.fit();
            reportSize(term.cols, term.rows, kind);
        } catch {
            // ignored
        }
    }, [reportSize]);

    React.useImperativeHandle(ref, () => ({
        write: enqueueWrite,
        clear: () => {
            const term = terminalRef.current;
            if (!term) {
                resetWriteState();
                return;
            }
            resetWriteState();
            term.clear();
            // Terminate any interrupted OSC/DCS string (`ESC \`) and restore ASCII G0/GL + default SGR
            // without touching the running program's DEC private modes (`?1049h`, mouse, focus, paste).
            term.write('\x1b\\\x1b(B\x0f\x1b[m\x1b[2J\x1b[H');
        },
        reset: () => {
            resetWriteState();
            // RIS as output, so it lands after what xterm still has queued. Erasing alone would keep the previous
            // program's modes: tmux's mouse and focus reporting would type every mouse move into the next attach
            // before tmux runs again.
            terminalRef.current?.write('\x1bc');
        },
        focus: () => terminalRef.current?.focus(),
        pasteFromClipboard,
        hasSelection: () => terminalRef.current?.hasSelection() ?? false,
        getSelectionText: () => terminalRef.current?.getSelection() ?? '',
    }), [enqueueWrite, pasteFromClipboard, resetWriteState]);

    React.useEffect(() => {
        const container = containerRef.current;
        if (!container) {
            return;
        }

        const term = new Terminal({
            // The Unicode 11 width table below is a proposed xterm API.
            allowProposedApi: true,
            cursorBlink: true,
            fontFamily: TERMINAL_WEB_FONT_STACK,
            fontSize: Math.max(8, Math.round(initialFontSizeRef.current)),
            lineHeight: initialLineHeightRef.current,
            scrollback: 5000,
            scrollSensitivity: wheelSpeedRef.current,
            screenReaderMode: false,
            disableStdin: !inputEnabledRef.current,
            // A program holding the mouse (tmux, a full-screen CLI) still lets Option+drag select natively on a Mac.
            macOptionClickForcesSelection: true,
            theme: initialXtermThemeRef.current,
        });
        terminalRef.current = term;

        const fitAddon = new FitAddon();
        fitAddonRef.current = fitAddon;
        term.loadAddon(fitAddon);
        term.loadAddon(new WebLinksAddon());
        // Character widths as tmux and the CLIs count them: with xterm's default Unicode 6 table symbols such
        // as ⏵ take the wrong width, the cursor drifts and a status line overwrites the line next to it.
        term.loadAddon(new Unicode11Addon());
        term.unicode.activeVersion = '11';
        try {
            const webgl = new WebglAddon();
            // A GPU that takes the context back (a driver reset, a sleeping computer) leaves xterm's DOM renderer drawing.
            webgl.onContextLoss(() => webgl.dispose());
            term.loadAddon(webgl);
        } catch {
            // No WebGL: xterm draws with its DOM renderer.
        }

        term.open(container);

        // A program that takes the mouse (tmux, whose scroll-back the wheel moves) gets one wheel turn per line moved.
        term.attachCustomWheelEventHandler(createXtermWheelTurnReporter(term, () => wheelSpeedRef.current));

        // What a program copies (Claude Code or Codex through tmux, or tmux's own selection) goes onto this computer's
        // clipboard. WebKit allows that only during a key press or a click, so a refused copy waits for the copy key.
        const copiedByProgram: { text: string | null } = { text: null };
        const osc52Disposable = term.parser.registerOscHandler(52, (data) => {
            const text = readOsc52CopiedText(data);
            if (text !== null) {
                copiedByProgram.text = text;
                void writeClipboardText(text).then((copied) => {
                    if (copied && copiedByProgram.text === text) copiedByProgram.text = null;
                });
            }
            return true;
        });

        // WebKit with a Chinese or Japanese input method: the "(" of Shift+9 must not come out as "9".
        const imeInput = createWebKitImeInput((data) => term.input(data, true));
        const onTextareaInput = (event: Event) => imeInput.onInput(event as InputEvent);
        const textarea = term.textarea;
        textarea?.addEventListener('input', onTextareaInput);

        term.attachCustomKeyEventHandler((event) => {
            if (!imeInput.onKey(event)) {
                return false;
            }
            if (event.type !== 'keydown') {
                return true;
            }

            const key = String((event as KeyboardEvent).key ?? '').toLowerCase();
            const isCopy = (event.ctrlKey || event.metaKey) && key === 'c';
            const isMac = resolveKeyboardPlatform() === 'macos';
            const isPasteKey = key === 'v' && !event.altKey;

            if (isCopy && term.hasSelection()) {
                event.preventDefault();
                event.stopPropagation();

                const selection = term.getSelection();
                // The user's own copy is newer than one a program made earlier.
                copiedByProgram.text = null;
                if (selection && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
                    void navigator.clipboard.writeText(selection).catch(() => {});
                } else if (typeof document !== 'undefined') {
                    try {
                        document.execCommand('copy');
                    } catch {
                        // ignored
                    }
                }

                return false;
            }

            // Cmd+C, or Ctrl+Shift+C off a Mac: plain Ctrl+C without a selection still interrupts the program.
            if (isCopy && (event.metaKey || event.shiftKey) && copiedByProgram.text !== null) {
                event.preventDefault();
                event.stopPropagation();
                const text = copiedByProgram.text;
                copiedByProgram.text = null;
                void writeClipboardText(text);
                return false;
            }

            if (isPasteKey && (isMac ? event.metaKey : event.ctrlKey)) {
                // The browser pastes (see the paste listener): its paste carries images as well as text.
                return false;
            }

            if (isPasteKey && isMac && event.ctrlKey && !event.metaKey) {
                // Ctrl+V is Claude Code's image paste on a Mac. No browser paste comes with it, so read the clipboard.
                event.preventDefault();
                event.stopPropagation();
                void pasteFromClipboard();
                return false;
            }

            return true;
        });

        const dataDisposable = term.onData((data) => {
            onInputRef.current(data);
        });

        // Ahead of xterm (capture), which would paste only the clipboard's text.
        const onPaste = (event: ClipboardEvent) => {
            // Input off (not connected): xterm takes no paste either.
            if (!onPasteImagesRef.current || !inputEnabledRef.current) return;
            const images = readClipboardImages(event.clipboardData);
            if (images.length === 0) return;
            event.preventDefault();
            event.stopPropagation();
            void pasteImages(images);
        };
        container.addEventListener('paste', onPaste, true);

        const initTimer = typeof window !== 'undefined'
            ? window.setTimeout(() => {
                fitTerminal('ready');
                term.focus();
                scheduleFlushWrites();
            }, 20)
            : null;

        const resizeObserver = typeof ResizeObserver !== 'undefined'
            ? new ResizeObserver(() => {
                if (resizeTimeoutRef.current !== null && typeof window !== 'undefined') {
                    window.clearTimeout(resizeTimeoutRef.current);
                }
                resizeTimeoutRef.current = typeof window !== 'undefined'
                    ? window.setTimeout(() => {
                        resizeTimeoutRef.current = null;
                        fitTerminal('resize');
                    }, 80)
                    : null;
            })
            : null;

        const onVisibilityChange = () => {
            if (typeof document === 'undefined' || document.visibilityState !== 'visible') {
                return;
            }
            if (writeTimerRef.current !== null && typeof window !== 'undefined') {
                window.clearTimeout(writeTimerRef.current);
                writeTimerRef.current = null;
            }
            if (previewTimerRef.current !== null && typeof window !== 'undefined') {
                window.clearTimeout(previewTimerRef.current);
                previewTimerRef.current = null;
            }
            if (outputPreviewDirtyRef.current) {
                applyOutputPreviewAttribute();
            }
            if (pendingWriteRef.current) {
                flushWritesRef.current();
            }
        };
        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', onVisibilityChange);
        }

        resizeObserver?.observe(container);

        return () => {
            dataDisposable.dispose();
            osc52Disposable.dispose();
            textarea?.removeEventListener('input', onTextareaInput);
            container.removeEventListener('paste', onPaste, true);
            if (typeof document !== 'undefined') {
                document.removeEventListener('visibilitychange', onVisibilityChange);
            }

            if (initTimer !== null && typeof window !== 'undefined') {
                window.clearTimeout(initTimer);
            }
            if (resizeTimeoutRef.current !== null && typeof window !== 'undefined') {
                window.clearTimeout(resizeTimeoutRef.current);
                resizeTimeoutRef.current = null;
            }

            resizeObserver?.disconnect();

            terminalRef.current = null;
            fitAddonRef.current = null;
            didReportReadyRef.current = false;
            lastReportedSizeRef.current = null;
            resetWriteState();
            disposeTerminalAfterPendingViewportSync(term);
        };
    }, [applyOutputPreviewAttribute, fitTerminal, pasteFromClipboard, pasteImages, resetWriteState, scheduleFlushWrites]);

    React.useEffect(() => {
        const term = terminalRef.current;
        if (!term) {
            return;
        }

        try {
            term.options.fontSize = Math.max(8, Math.round(props.fontSize));
            term.options.lineHeight = lineHeight;
            term.options.theme = xtermTheme;
        } catch {
            // ignored
        }

        fitTerminal('resize');
    }, [fitTerminal, lineHeight, props.fontSize, xtermTheme]);

    const inputEnabled = props.inputEnabled !== false;
    React.useEffect(() => {
        const term = terminalRef.current;
        if (term) term.options.disableStdin = !inputEnabled;
    }, [inputEnabled]);

    React.useEffect(() => {
        const term = terminalRef.current;
        if (term) term.options.scrollSensitivity = wheelSpeed;
    }, [wheelSpeed]);

    return (
        <div
            ref={containerRef}
            data-testid={props.testID}
            onMouseDownCapture={(event) => {
                if (event.button !== 0) {
                    return;
                }
                terminalRef.current?.focus();
            }}
            style={{
                width: '100%',
                height: '100%',
                minHeight: 0,
                minWidth: 0,
                overflow: 'hidden',
            }}
        />
    );
});
