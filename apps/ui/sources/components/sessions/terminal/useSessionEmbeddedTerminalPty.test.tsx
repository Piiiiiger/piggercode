import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { flushHookEffects, renderHook, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import type { Machine, Session } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const uploadToMachineSpy = vi.hoisted(() => vi.fn());
const realStorageRef = vi.hoisted(() => ({ current: null as null | typeof import('@/sync/domains/state/storageStore')['storage'] }));
const terminalEnsureSpy = vi.hoisted(() => vi.fn());
type TerminalInput = Readonly<{ terminalId: string; data: string }>;
const terminalInputSpy = vi.hoisted(() => vi.fn<(machineId: string, input: TerminalInput, opts?: { onIssued?: () => void }) => Promise<unknown>>());
const terminalReadSpy = vi.hoisted(() => vi.fn());
const terminalRepaintSpy = vi.hoisted(() => vi.fn());
const terminalResizeSpy = vi.hoisted(() => vi.fn());
const alertSpy = vi.hoisted(() => vi.fn());

// The machine end of an upload: the chunked transfer to the session's machine.
vi.mock('@/sync/domains/transfers/runtime/bulkTransferPipeline', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/sync/domains/transfers/runtime/bulkTransferPipeline')>()),
    uploadDaemonSessionAttachmentFromReader: (...args: unknown[]) => uploadToMachineSpy(...args),
}));

// The terminal's own machine calls (made only where a test gives the session a machine).
vi.mock('@/sync/ops/machineTerminal', () => ({
    machineTerminalEnsure: (...args: unknown[]) => terminalEnsureSpy(...args),
    machineTerminalRepaint: (...args: unknown[]) => terminalRepaintSpy(...args),
    machineTerminalRestart: vi.fn(),
    machineTerminalStreamRead: (...args: unknown[]) => terminalReadSpy(...args),
    machineTerminalClose: vi.fn(),
    machineTerminalInput: (...args: Parameters<typeof terminalInputSpy>) => terminalInputSpy(...args),
    machineTerminalResize: (...args: unknown[]) => terminalResizeSpy(...args),
}));

vi.mock('@/modal', () => ({
    Modal: { alert: (...args: unknown[]) => alertSpy(...args) },
}));

// Settings left unset: the attachment defaults apply. Sessions and machines are the app's real store.
vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub, createStorageStoreProxy } = await import('@/dev/testkit/mocks/storage');
    const store = createStorageStoreProxy(() => {
        if (!realStorageRef.current) throw new Error('Real storage must be initialized before rendering');
        return realStorageRef.current;
    });
    return createStorageModuleStub({ storage: store, getStorage: () => store });
});

realStorageRef.current = (await import('@/sync/domains/state/storageStore')).storage;

type UploadCall = Readonly<{ sessionId: string; request: Readonly<{ fileName: string; uploadLocation: string; sharedFolderPath?: string }> }>;

type TerminalChoice = Readonly<{ terminalKey: string; terminalMode: 'session_attach' | 'workspace_shell' }>;
const agentTerminal: TerminalChoice = { terminalKey: 'session-attach:session-1', terminalMode: 'session_attach' };
const shellTerminal: TerminalChoice = { terminalKey: 'session:session-1:terminal', terminalMode: 'workspace_shell' };
const noRenderer = { current: null };

async function renderSessionTerminal() {
    const { useSessionEmbeddedTerminalPty } = await import('./useSessionEmbeddedTerminalPty');
    return await renderHook((choice: TerminalChoice) => useSessionEmbeddedTerminalPty({
        sessionId: 'session-1',
        terminalKey: choice.terminalKey,
        terminalMode: choice.terminalMode,
        terminalRef: noRenderer,
    }), { initialProps: agentTerminal });
}

function screenshot(): File {
    return new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'image.png', { type: 'image/png' });
}

describe('useSessionEmbeddedTerminalPty pasted images', () => {
    beforeEach(() => {
        uploadToMachineSpy.mockReset();
        alertSpy.mockReset();
    });

    afterEach(() => {
        standardCleanup();
    });

    it('puts a pasted image where attachments go on the session machine, under a name of its own, and answers its path', async () => {
        uploadToMachineSpy.mockImplementation(async (call: UploadCall) => ({
            success: true,
            path: `/home/me/Downloads/${call.request.fileName}`,
            sizeBytes: 8,
            sha256: 'digest',
        }));
        const hook = await renderSessionTerminal();

        const paths = await hook.getCurrent().onPasteImages([screenshot()]);

        const call = uploadToMachineSpy.mock.calls[0]![0] as UploadCall;
        expect(call.sessionId).toBe('session-1');
        expect(call.request).toMatchObject({ uploadLocation: 'shared_folder', sharedFolderPath: '~/Downloads' });
        expect(call.request.fileName).toMatch(/^pasted-\d{8}-\d{6}-\d+-1\.png$/);
        expect(paths).toEqual([`/home/me/Downloads/${call.request.fileName}`]);
    });

    it('types nothing when the pane has switched to the session\'s other terminal before the upload finished', async () => {
        let finishUpload: (() => void) | null = null;
        uploadToMachineSpy.mockImplementation((call: UploadCall) => new Promise((resolve) => {
            finishUpload = () => resolve({ success: true, path: `/home/me/Downloads/${call.request.fileName}`, sizeBytes: 8, sha256: 'digest' });
        }));
        const hook = await renderSessionTerminal();

        const pasted = hook.getCurrent().onPasteImages([screenshot()]);
        await vi.waitFor(() => expect(finishUpload).not.toBeNull());
        await hook.rerender(shellTerminal);
        finishUpload!();

        await expect(pasted).resolves.toEqual([]);
    });

    it('says why when an image cannot be put on the machine, and types nothing', async () => {
        uploadToMachineSpy.mockResolvedValue({ success: false, error: 'No space left on device', failureReason: { code: 'disk_full' } });
        const hook = await renderSessionTerminal();

        const paths = await hook.getCurrent().onPasteImages([screenshot(), screenshot()]);

        expect(paths).toEqual([]);
        expect(uploadToMachineSpy).toHaveBeenCalledTimes(1);
        expect(alertSpy).toHaveBeenCalledWith(expect.any(String), t('failureReasons.disk_full'));
    });
});

describe('useSessionEmbeddedTerminalPty attach', () => {
    function seedSessionsAndMachines(state: Readonly<{ sessions: Record<string, Session>; machines: Record<string, Machine> }>) {
        realStorageRef.current!.setState(state);
    }

    afterEach(() => {
        seedSessionsAndMachines({ sessions: {}, machines: {} });
        standardCleanup();
    });

    it('attaches to the session as this app install, so each device gets an attach of its own', async () => {
        const now = Date.now();
        seedSessionsAndMachines({
            sessions: { 'session-1': createSessionFixture({ active: true, activeAt: now, updatedAt: now }) },
            machines: { 'machine-1': createMachineFixture({ active: true, activeAt: now, updatedAt: now }) },
        });
        terminalEnsureSpy.mockReset();
        // The machine turns the terminal down: nothing more is asked of it.
        terminalEnsureSpy.mockResolvedValue({ ok: false, errorCode: 'terminal_disabled', error: 'terminal_disabled' });
        const hook = await renderSessionTerminal();

        await act(async () => {
            hook.getCurrent().onReady(80, 24);
        });
        await flushHookEffects();

        const { getAppInstallId } = await import('@/sync/domains/state/appInstallId');
        const installId = getAppInstallId();
        expect(installId).toBeTruthy();
        expect(terminalEnsureSpy).toHaveBeenCalledWith('machine-1', expect.objectContaining({
            launch: { kind: 'session_attach', sessionId: 'session-1', viewerId: installId },
        }));
    });

    it('gives the machine the size the page took while the attach was on its way', async () => {
        const now = Date.now();
        seedSessionsAndMachines({
            sessions: { 'session-1': createSessionFixture({ active: true, activeAt: now, updatedAt: now }) },
            machines: { 'machine-1': createMachineFixture({ active: true, activeAt: now, updatedAt: now }) },
        });
        let answerAttach!: (answer: unknown) => void;
        terminalEnsureSpy.mockReset();
        terminalEnsureSpy.mockImplementation(() => new Promise((resolve) => { answerAttach = resolve; }));
        terminalReadSpy.mockReset();
        terminalReadSpy.mockImplementation(() => new Promise(() => {}));
        terminalResizeSpy.mockReset();
        terminalResizeSpy.mockResolvedValue({ ok: true });
        const hook = await renderSessionTerminal();

        await act(async () => {
            hook.getCurrent().onResize(108, 46);
            hook.getCurrent().onReady(108, 46);
        });
        await flushHookEffects();
        expect(terminalEnsureSpy).toHaveBeenCalledWith('machine-1', expect.objectContaining({ cols: 108, rows: 46 }));

        // The icons beside the terminal come a moment after it and take their width from it.
        await act(async () => {
            hook.getCurrent().onResize(103, 46);
        });
        await act(async () => {
            answerAttach({ ok: true, terminalId: 'terminal-1', reused: false });
        });
        await flushHookEffects();

        await vi.waitFor(() => expect(terminalResizeSpy).toHaveBeenLastCalledWith('machine-1', { terminalId: 'terminal-1', cols: 103, rows: 46 }));
    });
});

describe('useSessionEmbeddedTerminalPty typing', () => {
    // The relay's HTTP end: the request that dates the session's activity.
    let relayRequest: MockInstance;

    beforeEach(async () => {
        const { apiSocket } = await import('@/sync/api/session/apiSocket');
        relayRequest = vi.spyOn(apiSocket, 'request').mockImplementation(async () => new Response(
            JSON.stringify({ success: true, meaningfulActivityAt: 1 }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
        ));
    });

    afterEach(() => {
        relayRequest.mockRestore();
        standardCleanup();
    });

    it('tells the relay the session is in use when Enter is typed into its CLI, not at every key', async () => {
        const hook = await renderSessionTerminal();

        await act(async () => {
            hook.getCurrent().onInput('fix the box');
        });
        await flushHookEffects();
        expect(relayRequest).not.toHaveBeenCalled();

        await act(async () => {
            hook.getCurrent().onInput('\r');
        });
        await flushHookEffects();
        expect(relayRequest).toHaveBeenCalledTimes(1);
        expect(relayRequest).toHaveBeenCalledWith(
            '/v2/sessions/session-1/terminal-input',
            expect.objectContaining({ method: 'POST' }),
        );
    });

    it('does not count typing into a shell in the session\'s folder', async () => {
        const hook = await renderSessionTerminal();
        await hook.rerender(shellTerminal);

        await act(async () => {
            hook.getCurrent().onInput('ls\r');
        });
        await flushHookEffects();
        expect(relayRequest).not.toHaveBeenCalled();
    });
});

describe('useSessionEmbeddedTerminalPty in a pane that shows one conversation after another', () => {
    type Conversation = Readonly<{ sessionId: string; terminalKey: string; terminalMode: 'session_attach' }>;
    const conversation = (sessionId: string): Conversation => ({
        sessionId,
        terminalKey: `session-attach:${sessionId}`,
        terminalMode: 'session_attach',
    });

    beforeEach(async () => {
        // What the app keeps per PTY lives as long as the app; each test starts as a freshly opened app.
        const { resetTerminalInputRuntimeForTests } = await import('./useEmbeddedTerminalTransportHandlers');
        resetTerminalInputRuntimeForTests();
        const now = Date.now();
        realStorageRef.current!.setState({
            sessions: Object.fromEntries(['session-a', 'session-b'].map((id) => [
                id,
                createSessionFixture({ id, active: true, activeAt: now, updatedAt: now }),
            ])),
            machines: { 'machine-1': createMachineFixture({ active: true, activeAt: now, updatedAt: now }) },
        });
        // Each conversation's CLI runs in a PTY of its own on the machine; attaching again reuses it.
        terminalEnsureSpy.mockReset();
        terminalEnsureSpy.mockImplementation(async (_machineId: string, request: Readonly<{ terminalKey: string }>) => ({
            ok: true,
            terminalId: `pty-${request.terminalKey}`,
            reused: true,
        }));
        // A read is held open on the machine until output comes; none comes here.
        terminalReadSpy.mockReset();
        terminalReadSpy.mockImplementation(() => new Promise(() => {}));
        terminalRepaintSpy.mockReset();
        terminalRepaintSpy.mockResolvedValue({ ok: true, cursor: 0 });
        terminalInputSpy.mockReset();
        terminalInputSpy.mockImplementation(async (_machineId, _input, opts) => {
            opts?.onIssued?.();
            return { ok: true };
        });
    });

    afterEach(() => {
        realStorageRef.current!.setState({ sessions: {}, machines: {} });
        standardCleanup();
    });

    async function renderPane(first: Conversation) {
        const { useSessionEmbeddedTerminalPty } = await import('./useSessionEmbeddedTerminalPty');
        const pane = await renderHook((shown: Conversation) => useSessionEmbeddedTerminalPty({
            ...shown,
            terminalRef: noRenderer,
        }), { initialProps: first });
        await act(async () => {
            pane.getCurrent().onReady(80, 24);
        });
        return pane;
    }

    async function until(check: () => void) {
        await vi.waitFor(async () => {
            await flushHookEffects();
            check();
        });
    }

    const attachesOf = (shown: Conversation) => terminalEnsureSpy.mock.calls
        .filter(([, request]) => (request as Readonly<{ terminalKey: string }>).terminalKey === shown.terminalKey).length;
    const typedInto = (shown: Conversation) => terminalInputSpy.mock.calls
        .filter(([, input]) => input.terminalId === `pty-${shown.terminalKey}`)
        .map(([, input]) => input.data);

    it('keeps typing into a conversation\'s CLI after the pane showed another conversation and came back to it', async () => {
        const a = conversation('session-a');
        const b = conversation('session-b');
        const pane = await renderPane(a);
        await until(() => expect(pane.getCurrent().status).toBe('connected'));
        await act(async () => {
            pane.getCurrent().onInput('1');
        });
        await until(() => expect(typedInto(a)).toEqual(['1']));

        await pane.rerender(b);
        await until(() => {
            expect(attachesOf(b)).toBe(1);
            expect(pane.getCurrent().status).toBe('connected');
        });
        await act(async () => {
            pane.getCurrent().onInput('2');
        });
        await until(() => expect(typedInto(b)).toEqual(['2']));

        // Back to the first conversation: its attach is the same PTY as before.
        await pane.rerender(a);
        await until(() => {
            expect(attachesOf(a)).toBe(2);
            expect(pane.getCurrent().status).toBe('connected');
        });
        await act(async () => {
            pane.getCurrent().onInput('3');
        });
        await until(() => expect(typedInto(a)).toEqual(['1', '3']));
    });
});
