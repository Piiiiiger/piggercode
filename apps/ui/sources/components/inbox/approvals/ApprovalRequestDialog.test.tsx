import * as Clipboard from 'expo-clipboard';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { CustomModalConfig } from '@/modal/types';

const { push, fetchArtifactWithBody } = vi.hoisted(() => ({ push: vi.fn(), fetchArtifactWithBody: vi.fn() }));

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push } }).module);
// The relay answers here.
vi.mock('@/sync/sync', () => ({ sync: { fetchArtifactWithBody } }));

import { Modal } from '@/modal';
import { storage } from '@/sync/domains/state/storageStore';
import { useInboxContentModel } from '../useInboxContentModel';

const REQUEST = 'request-1';
const APPROVE = `piggercode session approve ${REQUEST}`;
const REJECT = `piggercode session reject ${REQUEST}`;

function approvalArtifact(approvalStatus: string, body?: string): DecryptedArtifact {
    return {
        id: REQUEST, title: 'Run a command', headerVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, isDecrypted: true, body,
        header: { v: 1, kind: 'approval_request.v1', title: 'Run a command', approvalStatus, actionId: 'machine.command.run' },
    };
}

const REQUEST_BODY = JSON.stringify({
    v: 1, status: 'open', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'mcp' },
    actionId: 'machine.command.run', actionArgs: { machineId: 'machine-1', command: 'make release' }, summary: 'Run a command',
});

let shown: Omit<CustomModalConfig, 'id'> | null = null;

beforeEach(() => {
    shown = null;
    push.mockReset();
    fetchArtifactWithBody.mockResolvedValue(approvalArtifact('open', REQUEST_BODY));
    Modal.registerProvider({
        showModal: (config) => { shown = config as Omit<CustomModalConfig, 'id'>; return 'modal-1'; },
        hideModal: () => {},
        updateCustomModalProps: () => {},
    });
    storage.setState((state) => ({ ...state, isDataReady: true, artifacts: { [REQUEST]: approvalArtifact('open') } }));
});

afterEach(() => {
    standardCleanup();
    storage.setState(storage.getInitialState(), true);
    vi.restoreAllMocks();
});

function setDecideAction(setting: Record<string, unknown>): void {
    storage.setState((state) => ({
        ...state,
        settings: { ...state.settings, actionsSettingsV1: { v: 1, actions: { 'approval.request.decide': setting } } } as typeof state.settings,
    }));
}

/** Taps the request in the inbox and renders the dialog that comes up. */
async function openFromInbox() {
    const inbox = await renderHook(() => useInboxContentModel());
    inbox.getCurrent().openApproval(REQUEST);
    const Dialog = shown!.component;
    const onClose = vi.fn();
    const screen = await renderScreen(<Dialog {...shown!.props} onClose={onClose} />);
    /** What the copy buttons put on the clipboard, from top to bottom. */
    const copyAll = async () => {
        const copy = vi.spyOn(Clipboard, 'setStringAsync').mockResolvedValue(true);
        for (const button of screen.findAllByType('Pressable' as never).filter((node) => node.props.accessibilityLabel === 'Copy')) {
            await act(async () => { await button.props.onPress(); });
        }
        return copy.mock.calls.map(([text]) => text);
    };
    return { screen, onClose, copyAll };
}

describe('an approval request in the inbox', () => {
    it('shows what would run and the commands that answer it', async () => {
        const { copyAll } = await openFromInbox();
        expect(await copyAll()).toEqual([expect.stringContaining('"command": "make release"'), APPROVE, REJECT]);
        // The page it used to lead to does not exist.
        expect(push).not.toHaveBeenCalled();
    });

    it('still says how to answer when what would run cannot be read', async () => {
        fetchArtifactWithBody.mockResolvedValue(null);
        const { screen, copyAll } = await openFromInbox();
        expect(screen.findByTestId('approval-request-arguments-unavailable')).toBeTruthy();
        expect(await copyAll()).toEqual([APPROVE, REJECT]);
    });

    it.each([
        { turnedOff: 'for the command line', setting: { disabledSurfaces: ['cli'] } },
        { turnedOff: 'altogether', setting: { enabled: false } },
    ])('offers no command while answering is turned off $turnedOff, but the way to its setting', async ({ setting }) => {
        setDecideAction(setting);
        const { screen, onClose, copyAll } = await openFromInbox();
        expect(await copyAll()).toEqual([expect.stringContaining('make release')]);
        await screen.pressByTestIdAsync('approval-request-open-settings');
        expect(push).toHaveBeenCalledWith('/settings/actions/approval.request.decide');
        expect(onClose).toHaveBeenCalled();
    });

    it('goes away once the request is answered', async () => {
        const { onClose } = await openFromInbox();
        expect(onClose).not.toHaveBeenCalled();
        await act(async () => {
            storage.setState((state) => ({ ...state, artifacts: { [REQUEST]: approvalArtifact('executed') } }));
        });
        expect(onClose).toHaveBeenCalled();
    });
});
