/**
 * @vitest-environment jsdom
 */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { builtInThemeSkin } from '@/dev/testkit/fixtures/themeSkinFixtures';
import { STANDARD_THEME_SKIN, type ThemeSkin } from '@/theme/skins/themeSkin';
import { ThemeSkinContext } from '@/theme/skins/ThemeSkinContext';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const fitSpy = vi.fn();
const focusSpy = vi.fn();
const loadAddonSpy = vi.fn();
const webglDisposeSpy = vi.fn();
const webglContextLossListeners: Array<() => void> = [];
const openSpy = vi.fn();
const attachCustomKeyEventHandlerSpy = vi.fn();
const attachCustomWheelEventHandlerSpy = vi.fn();
const onDataSpy = vi.fn();
const disposeSpy = vi.fn();
const pasteSpy = vi.fn();
const viewportTimerObservedDisposedSpy = vi.fn();
const terminalConstructorOptions: Record<string, unknown>[] = [];
const terminalInstances: MockTerminal[] = [];
let selectionText = '';
const registerOscHandlerSpy = vi.fn((_code: number, _handler: (data: string) => boolean) => ({ dispose: vi.fn() }));
// The browser clipboard (navigator.clipboard, absent in jsdom) is the boundary.
const writeTextSpy = vi.fn(async (_text: string) => {});
const readTextSpy = vi.fn(async () => 'this computer\'s clipboard');

const utf8Base64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');
const osc52Handler = () => registerOscHandlerSpy.mock.calls.find(([code]) => code === 52)?.[1];
const copyKey = (overrides: Partial<KeyboardEvent> = {}) => ({
    type: 'keydown', key: 'c', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false,
    preventDefault: vi.fn(), stopPropagation: vi.fn(), ...overrides,
}) as unknown as KeyboardEvent;

class MockTerminal {
    cols = 80;
    rows = 24;
    options: Record<string, unknown> = {};
    disposed = false;

    /**
     * The two input modes a program can leave on (xterm's `modes`): any-motion mouse reporting and focus reporting.
     * As in xterm, DECSET/DECRST set them, a full reset (RIS, `ESC c`, or `reset()`) clears them, and erasing the
     * screen leaves them. With `deferWrites`, written data waits for `flush()`, as in xterm's own write queue.
     */
    modes = { mouseTrackingMode: 'none' as 'none' | 'vt200' | 'any', sendFocusMode: false };
    /** xterm's width table (its `unicode` API): Unicode 6 until an addon switches it. */
    unicode = { activeVersion: '6' };
    deferWrites = false;
    private queued: string[] = [];

    constructor(options: Record<string, unknown> = {}) {
        this.options = options;
        terminalConstructorOptions.push(options);
        terminalInstances.push(this);
        // xterm 5.5's Viewport constructor queues an untracked syncScrollArea
        // timer. Model that third-party lifecycle boundary here.
        setTimeout(() => viewportTimerObservedDisposedSpy(this.disposed), 0);
    }

    loadAddon = loadAddonSpy;
    open = openSpy;
    focus = focusSpy;
    clear = vi.fn();
    hasSelection = vi.fn(() => selectionText.length > 0);
    getSelection = vi.fn(() => selectionText);
    attachCustomKeyEventHandler = attachCustomKeyEventHandlerSpy;
    attachCustomWheelEventHandler = attachCustomWheelEventHandlerSpy;
    /** xterm's root element and its screen, sized by the test: jsdom does no layout. */
    element = Object.assign(document.createElement('div'), { className: 'xterm' });
    textarea = document.createElement('textarea');
    input = vi.fn();
    parser = { registerOscHandler: registerOscHandlerSpy };
    write = vi.fn((data: string, callback?: () => void) => {
        if (this.deferWrites) this.queued.push(data);
        else this.parse(data);
        callback?.();
    });
    flush() {
        for (const data of this.queued.splice(0)) this.parse(data);
    }
    private parse(data: string) {
        for (const [sequence, mode, flag] of data.matchAll(/\x1bc|\x1b\[\?(\d+)([hl])/g)) {
            if (sequence === '\x1bc') this.modes = { mouseTrackingMode: 'none', sendFocusMode: false };
            if (mode === '1003') this.modes.mouseTrackingMode = flag === 'h' ? 'any' : 'none';
            if (mode === '1004') this.modes.sendFocusMode = flag === 'h';
        }
    }
    reset = vi.fn(() => {
        this.modes = { mouseTrackingMode: 'none', sendFocusMode: false };
    });
    paste = pasteSpy;
    dispose = () => {
        this.disposed = true;
        disposeSpy();
    };

    onData(callback: (data: string) => void) {
        onDataSpy.mockImplementation(callback);
        return { dispose: vi.fn() };
    }
}

vi.mock('@xterm/xterm', () => ({
    Terminal: MockTerminal,
}));

vi.mock('@xterm/addon-fit', () => ({
    FitAddon: class {
        fit = fitSpy;
    },
}));

vi.mock('@xterm/addon-web-links', () => ({
    WebLinksAddon: class {},
}));

vi.mock('@xterm/addon-unicode11', () => ({
    Unicode11Addon: class Unicode11Addon {},
}));

vi.mock('@xterm/addon-webgl', () => ({
    WebglAddon: class WebglAddon {
        onContextLoss = (listener: () => void) => {
            webglContextLossListeners.push(listener);
        };
        dispose = webglDisposeSpy;
    },
}));

vi.mock('@xterm/xterm/css/xterm.css', () => ({}));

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

describe('XtermTerminalView.web', () => {
    let container: HTMLDivElement;
    let root: ReturnType<typeof createRoot>;

    beforeEach(() => {
        fitSpy.mockReset();
        focusSpy.mockReset();
        loadAddonSpy.mockReset();
        openSpy.mockReset();
        attachCustomKeyEventHandlerSpy.mockReset();
        attachCustomWheelEventHandlerSpy.mockReset();
        onDataSpy.mockReset();
        disposeSpy.mockReset();
        pasteSpy.mockReset();
        viewportTimerObservedDisposedSpy.mockReset();
        terminalConstructorOptions.length = 0;
        terminalInstances.length = 0;
        appTheme.current = null;
        webglContextLossListeners.length = 0;
        webglDisposeSpy.mockClear();
        registerOscHandlerSpy.mockClear();
        selectionText = '';
        writeTextSpy.mockReset().mockResolvedValue(undefined);
        readTextSpy.mockClear();
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: writeTextSpy, readText: readTextSpy } });
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        if (vi.isFakeTimers()) {
            await vi.runAllTimersAsync();
        } else {
            await new Promise((resolve) => setTimeout(resolve, 0));
        }
        container.remove();
        vi.useRealTimers();
        delete (navigator as { clipboard?: unknown }).clipboard;
    });

    it('refocuses the terminal when the web container receives mouse down', async () => {
        const { XtermTerminalView } = await import('./XtermTerminalView.web');

        await act(async () => {
            root.render(
                <XtermTerminalView
                    testID="terminal"
                    fontSize={14}
                    onInput={() => {}}
                    onResize={() => {}}
                    onReady={() => {}}
                />,
            );
        });

        await act(async () => {
            await new Promise((resolve) => {
                setTimeout(resolve, 40);
            });
        });

        const terminalContainer = container.querySelector('[data-testid="terminal"]');
        expect(terminalContainer).not.toBeNull();
        const initialFocusCalls = focusSpy.mock.calls.length;
        expect(initialFocusCalls).toBeGreaterThan(0);

        await act(async () => {
            terminalContainer!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
        });

        expect(focusSpy.mock.calls.length).toBe(initialFocusCalls + 1);
    });

    it('scrolls a program that takes the mouse (tmux) one line per line the wheel moved, at the chosen speed', async () => {
        const { XtermTerminalView } = await import('./XtermTerminalView.web');
        await act(async () => {
            root.render(<XtermTerminalView fontSize={14} wheelSpeed={0.5} onInput={() => {}} onResize={() => {}} onReady={() => {}} />);
        });
        const term = terminalInstances[0]!;
        expect(term.options.scrollSensitivity).toBe(0.5);
        const screen = Object.assign(document.createElement('div'), { className: 'xterm-screen' });
        screen.getBoundingClientRect = () => ({ height: 24 * 20 }) as DOMRect;
        term.element.appendChild(screen);
        term.modes.mouseTrackingMode = 'vt200';
        const turns: number[] = [];
        term.element.addEventListener('wheel', (event) => turns.push((event as WheelEvent).deltaY));
        const onWheel = attachCustomWheelEventHandlerSpy.mock.calls[0]![0] as (event: WheelEvent) => boolean;

        // 6 rows of trackpad movement at half speed: three one-line turns, each reported by xterm itself.
        expect(onWheel(new WheelEvent('wheel', { deltaY: 6 * 20, deltaMode: WheelEvent.DOM_DELTA_PIXEL }))).toBe(false);
        expect(turns).toEqual([1, 1, 1]);

        await act(async () => {
            root.render(<XtermTerminalView fontSize={14} wheelSpeed={2} onInput={() => {}} onResize={() => {}} onReady={() => {}} />);
        });
        expect(term.options.scrollSensitivity).toBe(2);
    });

    it('counts character widths the way tmux and the CLIs do (Unicode 11), so a status line cannot overwrite its neighbour', async () => {
        const { XtermTerminalView } = await import('./XtermTerminalView.web');

        await act(async () => {
            root.render(
                <XtermTerminalView fontSize={14} onInput={() => {}} onResize={() => {}} onReady={() => {}} />,
            );
        });

        expect(terminalConstructorOptions.at(-1)).toEqual(expect.objectContaining({ allowProposedApi: true }));
        expect(loadAddonSpy.mock.calls.some(([addon]) => addon?.constructor?.name === 'Unicode11Addon')).toBe(true);
        expect(terminalInstances.at(-1)?.unicode.activeVersion).toBe('11');
    });

    it("draws with WebGL, and with xterm's DOM renderer once the GPU takes the context back", async () => {
        const { XtermTerminalView } = await import('./XtermTerminalView.web');

        await act(async () => {
            root.render(
                <XtermTerminalView fontSize={14} onInput={() => {}} onResize={() => {}} onReady={() => {}} />,
            );
        });

        expect(loadAddonSpy.mock.calls.some(([addon]) => addon?.constructor?.name === 'WebglAddon')).toBe(true);
        expect(webglDisposeSpy).not.toHaveBeenCalled();
        webglContextLossListeners.at(-1)?.();
        expect(webglDisposeSpy).toHaveBeenCalledTimes(1);
    });

    it('opts out of xterm screen reader DOM mode in the web surface', async () => {
        const { XtermTerminalView } = await import('./XtermTerminalView.web');

        await act(async () => {
            root.render(
                <XtermTerminalView
                    testID="terminal"
                    fontSize={14}
                    onInput={() => {}}
                    onResize={() => {}}
                    onReady={() => {}}
                />,
            );
        });

        expect(terminalConstructorOptions[0]).toEqual(
            expect.objectContaining({ screenReaderMode: false }),
        );
    });

    it('lets xterm viewport timers settle before disposing the terminal', async () => {
        vi.useFakeTimers();
        const { XtermTerminalView } = await import('./XtermTerminalView.web');

        await act(async () => {
            root.render(
                <XtermTerminalView
                    testID="terminal"
                    fontSize={14}
                    onInput={() => {}}
                    onResize={() => {}}
                    onReady={() => {}}
                />,
            );
        });

        await act(async () => {
            root.render(<></>);
        });

        expect(disposeSpy).not.toHaveBeenCalled();

        await act(async () => {
            await vi.runAllTimersAsync();
        });

        expect(viewportTimerObservedDisposedSpy).toHaveBeenCalledWith(false);
        expect(disposeSpy).toHaveBeenCalledTimes(1);
    });
    it('copies onto this computer what a program in the terminal copies (Claude Code and Codex through tmux, or tmux itself)', async () => {
        const { XtermTerminalView } = await import('./XtermTerminalView.web');
        await act(async () => {
            root.render(<XtermTerminalView fontSize={14} onInput={() => {}} onResize={() => {}} onReady={() => {}} />);
        });

        const handler = osc52Handler();
        expect(handler).toBeTypeOf('function');
        expect(handler!(`c;${utf8Base64('终端里的文字 ✓')}`)).toBe(true);
        // tmux names no clipboard: `ESC ] 52 ; ; <base64>`.
        expect(handler!(`;${utf8Base64('tmux selection')}`)).toBe(true);
        await act(async () => {});

        expect(writeTextSpy.mock.calls.map(([text]) => text)).toEqual(['终端里的文字 ✓', 'tmux selection']);
    });

    it('never hands this computer\'s clipboard to a program that asks for it', async () => {
        const { XtermTerminalView } = await import('./XtermTerminalView.web');
        await act(async () => {
            root.render(<XtermTerminalView fontSize={14} onInput={() => {}} onResize={() => {}} onReady={() => {}} />);
        });

        const handler = osc52Handler();
        expect(handler).toBeTypeOf('function');
        expect(handler!('c;?')).toBe(true);
        await act(async () => {});

        expect(readTextSpy).not.toHaveBeenCalled();
        expect(writeTextSpy).not.toHaveBeenCalled();
    });

    it('writes a copy the browser refused on the next copy key, and leaves plain Ctrl+C to the program', async () => {
        const { XtermTerminalView } = await import('./XtermTerminalView.web');
        await act(async () => {
            root.render(<XtermTerminalView fontSize={14} onInput={() => {}} onResize={() => {}} onReady={() => {}} />);
        });
        // WebKit outside a key press or click.
        writeTextSpy.mockRejectedValueOnce(new DOMException('Not allowed', 'NotAllowedError'));

        const handler = osc52Handler();
        expect(handler).toBeTypeOf('function');
        handler!(`c;${utf8Base64('copied in Claude')}`);
        await act(async () => {});
        expect(writeTextSpy).toHaveBeenCalledTimes(1);

        const keyHandler = attachCustomKeyEventHandlerSpy.mock.calls[0]![0] as (event: KeyboardEvent) => boolean;
        // Ctrl+C with nothing selected interrupts the program.
        expect(keyHandler(copyKey({ metaKey: false, ctrlKey: true }))).toBe(true);
        expect(writeTextSpy).toHaveBeenCalledTimes(1);

        const event = copyKey();
        expect(keyHandler(event)).toBe(false);
        expect(event.preventDefault).toHaveBeenCalled();
        expect(writeTextSpy.mock.calls.map(([text]) => text)).toEqual(['copied in Claude', 'copied in Claude']);
    });

    it('copies the terminal\'s own selection on the copy key', async () => {
        const { XtermTerminalView } = await import('./XtermTerminalView.web');
        await act(async () => {
            root.render(<XtermTerminalView fontSize={14} onInput={() => {}} onResize={() => {}} onReady={() => {}} />);
        });
        const keyHandler = attachCustomKeyEventHandlerSpy.mock.calls[0]![0] as (event: KeyboardEvent) => boolean;
        selectionText = 'selected text';
        expect(keyHandler(copyKey())).toBe(false);

        expect(writeTextSpy).toHaveBeenCalledWith('selected text');
    });

    it('starts a new stream with no mouse or focus reporting left on, after the output xterm still has queued', async () => {
        const { XtermTerminalView } = await import('./XtermTerminalView.web');
        const ref = React.createRef<import('./XtermTerminalView.web').XtermTerminalHandle>();
        await act(async () => {
            root.render(<XtermTerminalView ref={ref} fontSize={14} onInput={() => {}} onResize={() => {}} onReady={() => {}} />);
        });
        const term = terminalInstances[0]!;
        // tmux turns these on for Claude Code. A re-attach starts a new stream before tmux runs again, and a terminal
        // still reporting would send every mouse move to it as typed text; some of the old output may still be queued.
        term.deferWrites = true;
        term.write('\x1b[?1003h\x1b[?1004h');

        act(() => ref.current!.reset());
        term.flush();

        expect(term.modes).toEqual({ mouseTrackingMode: 'none', sendFocusMode: false });
    });

    it('keeps the program\'s mouse and focus reporting when the screen is only cleared', async () => {
        const { XtermTerminalView } = await import('./XtermTerminalView.web');
        const ref = React.createRef<import('./XtermTerminalView.web').XtermTerminalHandle>();
        await act(async () => {
            root.render(<XtermTerminalView ref={ref} fontSize={14} onInput={() => {}} onResize={() => {}} onReady={() => {}} />);
        });
        const term = terminalInstances[0]!;
        term.write('\x1b[?1003h\x1b[?1004h');

        // The pane's Clear button: tmux keeps running and still expects the modes it turned on, while an
        // interrupted OSC/DCS sequence or line-drawing charset from before a gap is closed cleanly.
        act(() => ref.current!.clear());

        expect(term.modes).toEqual({ mouseTrackingMode: 'any', sendFocusMode: true });
        expect(term.write).toHaveBeenLastCalledWith('\x1b\\\x1b(B\x0f\x1b[m\x1b[2J\x1b[H');
    });

    it('updates fontSize in place without disposing and recreating the Terminal instance', async () => {
        const { XtermTerminalView } = await import('./XtermTerminalView.web');
        await act(async () => {
            root.render(<XtermTerminalView fontSize={14} onInput={() => {}} onResize={() => {}} onReady={() => {}} />);
        });
        expect(terminalInstances).toHaveLength(1);
        const firstTerm = terminalInstances[0]!;

        await act(async () => {
            root.render(<XtermTerminalView fontSize={16} onInput={() => {}} onResize={() => {}} onReady={() => {}} />);
        });

        expect(terminalInstances).toHaveLength(1);
        expect(firstTerm.disposed).toBe(false);
        expect(firstTerm.options.fontSize).toBe(16);
    });

    it('gives its lines the height of the skin, and changes it in place', async () => {
        const { XtermTerminalView } = await import('./XtermTerminalView.web');
        const show = (skin: ThemeSkin) => act(async () => {
            root.render(
                <ThemeSkinContext.Provider value={skin}>
                    <XtermTerminalView fontSize={14} onInput={() => {}} onResize={() => {}} onReady={() => {}} />
                </ThemeSkinContext.Provider>,
            );
        });
        const terminal = builtInThemeSkin('terminalDark');
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 800, height: 400 } as DOMRect);

        await show(terminal);
        expect(terminalConstructorOptions[0]?.lineHeight).toBe(terminal.terminal!.lineHeight);
        const fits = fitSpy.mock.calls.length;
        await show(STANDARD_THEME_SKIN);
        expect(terminalInstances).toHaveLength(1);
        expect(terminalInstances[0]!.options.lineHeight).toBe(1);
        expect(fitSpy.mock.calls.length).toBeGreaterThan(fits);
    });

    it("draws with the app theme's 16 terminal colors, and follows a theme that changes only those", async () => {
        const { darkTheme } = await import('@/theme');
        const { buildXtermTheme } = await import('./xtermTheme');
        const { XtermTerminalView } = await import('./XtermTerminalView.web');
        const redrawn = { ...darkTheme, colors: { ...darkTheme.colors, ansi: { ...darkTheme.colors.ansi, green: '#123456' } } };

        appTheme.current = darkTheme;
        await act(async () => {
            root.render(<XtermTerminalView fontSize={14} onInput={() => {}} onResize={() => {}} onReady={() => {}} />);
        });
        const term = terminalInstances[0]!;
        expect(terminalConstructorOptions[0]?.theme).toEqual(buildXtermTheme(darkTheme.colors));

        appTheme.current = redrawn;
        await act(async () => {
            root.render(<XtermTerminalView fontSize={14} onInput={() => {}} onResize={() => {}} onReady={() => {}} />);
        });

        expect(terminalInstances).toHaveLength(1);
        expect(term.options.theme).toEqual({ ...buildXtermTheme(darkTheme.colors), green: '#123456' });
    });

    it('drops a refused program copy once the user copies their own selection', async () => {
        const { XtermTerminalView } = await import('./XtermTerminalView.web');
        await act(async () => {
            root.render(<XtermTerminalView fontSize={14} onInput={() => {}} onResize={() => {}} onReady={() => {}} />);
        });
        writeTextSpy.mockRejectedValueOnce(new DOMException('Not allowed', 'NotAllowedError'));
        osc52Handler()!(`c;${utf8Base64('older program copy')}`);
        await act(async () => {});

        const keyHandler = attachCustomKeyEventHandlerSpy.mock.calls[0]![0] as (event: KeyboardEvent) => boolean;
        selectionText = 'my selection';
        expect(keyHandler(copyKey())).toBe(false);
        selectionText = '';
        keyHandler(copyKey());

        expect(writeTextSpy.mock.calls.map(([text]) => text)).toEqual(['older program copy', 'my selection']);
    });

    it('types the "(" of Shift+9 that WebKit\'s input method delivers before the key, not the key\'s own "9"', async () => {
        const { XtermTerminalView } = await import('./XtermTerminalView.web');
        await act(async () => {
            root.render(<XtermTerminalView fontSize={14} onInput={() => {}} onResize={() => {}} onReady={() => {}} />);
        });
        const term = terminalInstances[0]!;
        const keyHandler = attachCustomKeyEventHandlerSpy.mock.calls[0]![0] as (event: KeyboardEvent) => boolean;

        keyHandler(copyKey({ key: 'Shift', keyCode: 16, shiftKey: true, metaKey: false }));
        term.textarea.dispatchEvent(new InputEvent('input', { data: '(', inputType: 'insertText', composed: true }));
        const nine = copyKey({ key: '9', keyCode: 57, shiftKey: true, metaKey: false });

        expect(keyHandler(nine)).toBe(false);
        expect(nine.preventDefault).toHaveBeenCalled();
        expect(term.input).toHaveBeenCalledWith('(', true);
    });

    it('lets the browser paste on the paste shortcut, so pasted images reach the page', async () => {
        const { XtermTerminalView } = await import('./XtermTerminalView.web');
        await act(async () => {
            root.render(<XtermTerminalView fontSize={14} onInput={() => {}} onResize={() => {}} onReady={() => {}} />);
        });

        const keyHandler = attachCustomKeyEventHandlerSpy.mock.calls[0]![0] as (event: KeyboardEvent) => boolean;
        const preventDefault = vi.fn();
        const handled = keyHandler({ type: 'keydown', key: 'v', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, preventDefault, stopPropagation: vi.fn() } as unknown as KeyboardEvent);

        // xterm leaves the key alone and the browser's own paste runs.
        expect(handled).toBe(false);
        expect(preventDefault).not.toHaveBeenCalled();
    });

    it('pastes a copied image as the path of its upload on the machine', async () => {
        const { XtermTerminalView } = await import('./XtermTerminalView.web');
        const onPasteImages = vi.fn(async (_images: readonly File[]) => ["/home/me/Shots (Mac) it's/paste one.png"]);
        await act(async () => {
            root.render(
                <XtermTerminalView testID="terminal" fontSize={14} onInput={() => {}} onResize={() => {}} onReady={() => {}} onPasteImages={onPasteImages} />,
            );
        });

        const image = new File([new Uint8Array([137, 80, 78, 71])], 'image.png', { type: 'image/png' });
        const paste = new Event('paste', { bubbles: true, cancelable: true });
        Object.defineProperty(paste, 'clipboardData', {
            value: {
                items: [{ kind: 'file', type: 'image/png', getAsFile: () => image }],
                getData: () => '',
            },
        });
        await act(async () => {
            container.querySelector('[data-testid="terminal"]')!.dispatchEvent(paste);
            // The upload answers asynchronously.
            await new Promise((resolve) => setTimeout(resolve, 0));
        });

        expect(paste.defaultPrevented).toBe(true);
        expect(onPasteImages).toHaveBeenCalledWith([image]);
        // Typed like a dropped file, so Claude Code and Codex attach it as an image.
        expect(pasteSpy.mock.calls).toEqual([["/home/me/Shots\\ \\(Mac\\)\\ it\\'s/paste\\ one.png"]]);
    });
    describe('pasting on request (a paste button, or a key without a browser paste of its own)', () => {
        const setClipboard = (clipboard: Readonly<{ read?: () => Promise<unknown>; readText?: () => Promise<string> }> | null) => {
            Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard ?? undefined });
        };
        const refuse = async () => { throw new DOMException('Read permission denied.', 'NotAllowedError'); };

        async function renderPastable(inputEnabled = true) {
            const { XtermTerminalView } = await import('./XtermTerminalView.web');
            const handle = React.createRef<import('./XtermTerminalView.web').XtermTerminalHandle>();
            const render = (enabled: boolean) => act(async () => {
                root.render(<XtermTerminalView ref={handle} fontSize={14} onInput={() => {}} onResize={() => {}} onReady={() => {}} inputEnabled={enabled} />);
            });
            await render(inputEnabled);
            return { paste: () => handle.current!.pasteFromClipboard(), setInputEnabled: render };
        }

        it('hands the text over whole, as one paste', async () => {
            const text = '  indented\n\tsecond line \n\n';
            setClipboard({ readText: async () => text });
            const { paste } = await renderPastable();
            expect(await paste()).toBe('pasted');
            expect(pasteSpy.mock.calls).toEqual([[text]]);
        });

        it('takes the text when the browser refuses only the pictures', async () => {
            setClipboard({ read: refuse, readText: async () => 'text only' });
            const { paste } = await renderPastable();
            expect(await paste()).toBe('pasted');
            expect(pasteSpy.mock.calls).toEqual([['text only']]);
        });

        it('tells a refusal from an empty clipboard', async () => {
            const { paste } = await renderPastable();
            setClipboard({ read: refuse, readText: refuse });
            expect(await paste()).toBe('refused');
            setClipboard(null);
            expect(await paste()).toBe('refused');
            setClipboard({ readText: async () => '' });
            expect(await paste()).toBe('empty');
            expect(pasteSpy).not.toHaveBeenCalled();
        });

        it('sends nothing without a connection, even one that dropped while the clipboard was read', async () => {
            const readText = vi.fn(async () => 'late');
            setClipboard({ readText });
            const offline = await renderPastable(false);
            expect(await offline.paste()).toBe('not_connected');
            expect(readText).not.toHaveBeenCalled();

            let answer: (text: string) => void = () => {};
            setClipboard({ readText: () => new Promise((resolve) => { answer = resolve; }) });
            await offline.setInputEnabled(true);
            const outcome = offline.paste();
            await offline.setInputEnabled(false);
            answer('late');
            expect(await outcome).toBe('not_connected');
            expect(pasteSpy).not.toHaveBeenCalled();
        });
    });

    it('takes no typing or pasting while the terminal is not connected, and takes it again once it is', async () => {
        const { XtermTerminalView } = await import('./XtermTerminalView.web');
        const onPasteImages = vi.fn(async (_images: readonly File[]) => ['/home/me/Downloads/paste.png']);
        const view = (inputEnabled: boolean) => (
            <XtermTerminalView testID="terminal" fontSize={14} onInput={() => {}} onResize={() => {}} onReady={() => {}} onPasteImages={onPasteImages} inputEnabled={inputEnabled} />
        );
        await act(async () => {
            root.render(view(false));
        });
        expect(terminalConstructorOptions[0]).toEqual(expect.objectContaining({ disableStdin: true }));

        const image = new File([new Uint8Array([137, 80, 78, 71])], 'image.png', { type: 'image/png' });
        const paste = new Event('paste', { bubbles: true, cancelable: true });
        Object.defineProperty(paste, 'clipboardData', {
            value: { items: [{ kind: 'file', type: 'image/png', getAsFile: () => image }], getData: () => '' },
        });
        await act(async () => {
            container.querySelector('[data-testid="terminal"]')!.dispatchEvent(paste);
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(onPasteImages).not.toHaveBeenCalled();

        await act(async () => {
            root.render(view(true));
        });
        expect(terminalConstructorOptions[0]?.disableStdin).toBe(false);
    });

    it('flushes idle writes in a microtask before the next animation frame while coalescing synchronous writes and keeping preview attribute updates on rAF', async () => {
        const rafCallbacks: FrameRequestCallback[] = [];
        const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
            rafCallbacks.push(cb);
            return rafCallbacks.length;
        });
        const cancelRafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

        try {
            const { XtermTerminalView } = await import('./XtermTerminalView.web');
            const ref = React.createRef<import('./XtermTerminalView.web').XtermTerminalHandle>();
            await act(async () => {
                root.render(<XtermTerminalView testID="terminal" ref={ref} fontSize={14} onInput={() => {}} onResize={() => {}} onReady={() => {}} />);
            });
            const term = terminalInstances[0]!;
            term.write.mockClear();
            const el = container.querySelector('[data-testid="terminal"]')!;

            let finishFirstWrite: (() => void) | undefined;
            term.write.mockImplementationOnce((_data: string, cb?: () => void) => {
                finishFirstWrite = cb;
            });

            act(() => {
                ref.current!.write('a');
                ref.current!.write('b');
            });

            // Synchronous calls coalesce and flush in a microtask BEFORE any requestAnimationFrame callback runs.
            await Promise.resolve();
            expect(term.write).toHaveBeenCalledTimes(1);
            expect(term.write).toHaveBeenCalledWith('ab', expect.any(Function));
            // Preview attribute waits for the animation-frame flush rather than mutating synchronously on write.
            expect(el.getAttribute('data-happier-terminal-text')).toBeNull();

            // Subsequent writes while isWriting is true wait for the write callback + rAF backpressure.
            act(() => {
                ref.current!.write('c');
            });
            await Promise.resolve();
            expect(term.write).toHaveBeenCalledTimes(1);

            finishFirstWrite?.();
            expect(term.write).toHaveBeenCalledTimes(1);

            for (const cb of rafCallbacks.splice(0)) {
                cb(16);
            }
            expect(term.write).toHaveBeenCalledTimes(2);
            expect(term.write).toHaveBeenLastCalledWith('c', expect.any(Function));
            expect(el.getAttribute('data-happier-terminal-text')).toBe('abc');
        } finally {
            rafSpy.mockRestore();
            cancelRafSpy.mockRestore();
        }
    });
});
