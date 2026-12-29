import * as Clipboard from 'expo-clipboard';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import type { ModalConfig } from '@/modal/types';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { SessionTerminalActionsProvider, useOfferSessionTerminalActions } from '@/components/sessions/nativeTerminal/sessionTerminalActions';
import { Modal } from '@/modal';
import { buildReviewCommentsText } from '@/sync/domains/input/reviewComments/reviewCommentPrompt';
import type { ReviewCommentDraft } from '@/sync/domains/input/reviewComments/reviewCommentTypes';
import { storage } from '@/sync/domains/state/storageStore';
import { buildWorkspaceCacheKey } from '@/sync/domains/workspaces/workspaceScope';
import { ReviewDraftSummary } from './ReviewDraftSummary';

const SESSION = 's1';
const WORKSPACE = buildWorkspaceCacheKey({ serverId: 'server-1', machineId: 'machine-1', rootPath: '/repo' });
const comment = (id: string, line: number): ReviewCommentDraft => ({
    id, filePath: 'src/a.ts', source: 'file', anchor: { kind: 'line', filePath: 'src/a.ts', line },
    snapshot: { selectedLines: ['const x = 1;'], beforeContext: [], afterContext: [] }, body: `Comment ${id}`, createdAt: 1,
});
const comments = [comment('a', 1), comment('b', 2)];
const saved = () => storage.getState().reviewCommentsDraftsByWorkspaceCacheKey[WORKSPACE] ?? [];
const terminal = { refresh: () => {}, clear: () => {}, focus: vi.fn() };

let dialog: Omit<ModalConfig, 'id'> | null = null;

function Terminal() {
    useOfferSessionTerminalActions(terminal);
    return null;
}

/** The bar as the review of a session shows it, beside the session's terminal. */
const renderBar = () => renderScreen(
    <AppPaneProvider>
        <SessionTerminalActionsProvider><Terminal /><ReviewDraftSummary sessionId={SESSION} /></SessionTerminalActionsProvider>
    </AppPaneProvider>,
);

beforeEach(() => {
    dialog = null;
    terminal.focus.mockReset();
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0));
    Modal.registerProvider({
        showModal: (config) => { dialog = config; return 'dialog-1'; },
        hideModal: () => {},
        updateCustomModalProps: () => {},
    });
    const session = createSessionFixture({ id: SESSION, serverId: 'server-1' });
    storage.setState((state) => ({
        ...state,
        sessions: { [SESSION]: { ...session, metadata: { ...session.metadata!, machineId: 'machine-1', path: '/repo' } } },
    }));
    for (const entry of comments) storage.getState().upsertWorkspaceReviewCommentDraft(WORKSPACE, entry);
});

afterEach(() => {
    standardCleanup();
    storage.getState().clearWorkspaceReviewCommentDrafts(WORKSPACE);
    storage.setState(storage.getInitialState(), true);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

async function press(screen: Awaited<ReturnType<typeof renderBar>>, testID: string) {
    await act(async () => {
        screen.pressByTestId(testID);
        await new Promise((resolve) => setTimeout(resolve, 20));
    });
}

describe('ReviewDraftSummary', () => {
    it('copies every comment for the agent, then goes to its terminal and keeps the comments', async () => {
        const copy = vi.spyOn(Clipboard, 'setStringAsync').mockResolvedValue(true);
        const screen = await renderBar();

        await press(screen, 'review-drafts-copy');

        expect(copy.mock.calls).toEqual([[buildReviewCommentsText(comments)]]);
        expect(terminal.focus).toHaveBeenCalledOnce();
        expect(saved()).toEqual(comments);
    });

    it('says when the comments could not be copied, and stays', async () => {
        vi.spyOn(Clipboard, 'setStringAsync').mockRejectedValue(new Error('denied'));
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const screen = await renderBar();

        await press(screen, 'review-drafts-copy');

        expect(dialog?.type).toBe('alert');
        expect(terminal.focus).not.toHaveBeenCalled();
        expect(saved()).toEqual(comments);
    });

    it('deletes the comments once that is confirmed', async () => {
        const screen = await renderBar();

        await press(screen, 'review-drafts-clear');
        expect(dialog).toMatchObject({ type: 'confirm', destructive: true });
        expect(saved()).toEqual(comments);

        await act(async () => { Modal.resolveConfirm('dialog-1', false); });
        expect(saved()).toEqual(comments);

        await press(screen, 'review-drafts-clear');
        await act(async () => { Modal.resolveConfirm('dialog-1', true); });
        expect(saved()).toEqual([]);
        expect(screen.findByTestId('review-drafts-summary')).toBeNull();
    });
});
