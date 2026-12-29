import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { installSessionDetailsPanelCommonModuleMocks } from '../sessionDetailsPanelTestHelpers';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let capturedInactiveProps: any = null;
const machineRPC = vi.hoisted(() => vi.fn(async () => ({ type: 'success', sessionId: 's1' })));
const loadCommitHistorySpy = vi.hoisted(() => vi.fn());
let machineReachable = false;
let machineRpcTargetAvailable = false;
let sessionPath: string | null = '/repo';
let projectPath: string | null = '/repo';
let activeGitSubTab: 'commit' | 'update' | 'history' = 'commit';

installSessionDetailsPanelCommonModuleMocks({
    storage: async () => {
        const { createStorageModuleStub, createStorageStoreMock } = await import('@/dev/testkit/mocks/storage');
        const { createMachineFixture, createSessionFixture } = await import('@/dev/testkit');
        const { settingsDefaults } = await import('@/sync/domains/settings/settings');
        const machine = createMachineFixture({ id: 'm1', active: true });
        return createStorageModuleStub({
            storage: createStorageStoreMock({
                sessions: { s1: createSessionFixture({ id: 's1', active: false, metadata: { path: '/repo', host: 'mbp', machineId: 'm1', flavor: 'claude', claudeSessionId: 'claude-1' } }) },
                machines: { m1: { ...machine, metadata: { ...machine.metadata!, daemonNativeTerminalSessionsSupported: true } } },
                settings: settingsDefaults,
                markSessionResuming: () => undefined,
                armSessionResumingFallback: () => undefined,
                clearSessionResuming: () => undefined,
            } as never),
            useSetting: () => null,
            useProjectForSession: () => (
                projectPath
                    ? { key: { machineId: 'm1', path: projectPath } }
                    : null
            ),
            useProjectSessions: () => [],
            useAllMachines: () => (
                machineReachable
                    ? [{ id: 'm1', active: true, activeAt: 1, metadata: { host: 'mbp', platform: 'darwin', happyCliVersion: '0', happyHomeDir: '/tmp/.h', homeDir: '/tmp' } }]
                    : [{ id: 'm1', active: false, activeAt: 1, metadata: { host: 'mbp', platform: 'darwin', happyCliVersion: '0', happyHomeDir: '/tmp/.h', homeDir: '/tmp' } }]
            ),
            useSession: () => ({ active: false, metadata: { machineId: 'm1', path: sessionPath } }),
            useSessionProjectScmCommitSelectionPaths: () => [],
            useSessionProjectScmCommitSelectionPatches: () => [],
            useSessionProjectScmInFlightOperation: () => null,
            useSessionProjectScmOperationLog: () => [],
            useSessionProjectScmSnapshot: () => null,
            useSessionProjectScmSnapshotError: () => ({
                message: 'Remote commands are off on that computer.',
                at: 1,
                failureReason: { code: 'shared_computer_commands_off' },
            }),
            useSessionRealtimeScmTranscriptConsumer: () => {},
            useSessionProjectScmTouchedPaths: () => [],
        });
    },
});

vi.mock('@/components/appShell/panes/hooks/useAppPaneScope', () => ({
    useAppPaneScope: () => ({
        scopeState: {},
    }),
}));

vi.mock('./useSessionRightPanelGitTabState', () => ({
    useSessionRightPanelGitTabState: () => ({
        activeGitSubTab,
        setActiveGitSubTab: vi.fn(),
        commitDraftMessage: '',
        setCommitDraftMessage: vi.fn(),
    }),
}));

vi.mock('./useSessionRightPanelGitOpenDetails', () => ({
    useSessionRightPanelGitOpenDetails: () => ({
        openFileInDetails: vi.fn(),
        openFileInDetailsPinned: vi.fn(),
        openCommitInDetails: vi.fn(),
    }),
}));

vi.mock('@/hooks/session/files/useScmCommitHistory', () => ({
    useScmCommitHistory: () => ({
        historyEntries: [],
        historyLoading: false,
        historyHasMore: false,
        loadCommitHistory: loadCommitHistorySpy,
    }),
}));

vi.mock('@/hooks/session/files/useFilesScmOperations', () => ({
    useFilesScmOperations: () => ({
        scmOperationBusy: false,
        scmOperationStatus: null,
        commitPreflight: { allowed: true, message: null },
        pullPreflight: { allowed: true, message: null },
        pushPreflight: { allowed: true, message: null },
        runRemoteOperation: vi.fn(),
        createCommitFromMessage: vi.fn(),
        commitMessageGeneratorEnabled: false,
        generateCommitMessageSuggestion: vi.fn(),
    }),
}));

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: () => false,
}));

vi.mock('@/components/sessions/sourceControl/states', () => ({
    NotSourceControlRepositoryState: () => React.createElement('NotSourceControlRepositoryState'),
    SourceControlUnavailableState: (props: any) => React.createElement('SourceControlUnavailableState', props),
    SourceControlSessionInactiveState: (props: any) => {
        capturedInactiveProps = props;
        return React.createElement('SourceControlSessionInactiveState', props);
    },
}));

// The network.
vi.mock('@/sync/api/session/apiSocket', () => ({ apiSocket: { machineRPC } }));

vi.mock('@/components/sessions/model/useSessionMachineReachability', () => ({
    useSessionMachineReachability: () => ({
        machineReachable,
        machineOnline: machineReachable,
        machineRpcTargetAvailable,
    }),
}));

vi.mock('@/scm/registry/scmUiBackendRegistry', () => ({
    scmUiBackendRegistry: {
        getPluginForSnapshot: () => ({
            displayName: 'Git',
            commitActionConfig: () => ({ label: 'Commit' }),
        }),
    },
}));

vi.mock('@/scm/scmStatusSync', () => ({
    scmStatusSync: {
        invalidateFromUserAndAwait: vi.fn(),
        invalidateFromAutoRefreshAndAwait: vi.fn(async () => {}),
    },
}));

describe('SessionRightPanelGitView (inactive session resume)', () => {
    beforeEach(() => {
        machineReachable = false;
        machineRpcTargetAvailable = false;
        sessionPath = '/repo';
        projectPath = '/repo';
        activeGitSubTab = 'commit';
        loadCommitHistorySpy.mockReset();
    });

    it('opens the stopped session again', async () => {
        capturedInactiveProps = null;
        machineReachable = true;

        const { SessionRightPanelGitView } = await import('./SessionRightPanelGitView');

        await renderScreen(<SessionRightPanelGitView sessionId="s1" scopeId="session:s1" />);
        capturedInactiveProps.onReopenSession();

        await vi.waitFor(() => expect(machineRPC).toHaveBeenCalledWith('m1', 'spawn-happy-session', expect.objectContaining({
            type: 'resume-session', sessionId: 's1',
        }), expect.anything()));
    });

    it('offers nothing to press while the computer is offline', async () => {
        capturedInactiveProps = null;

        const { SessionRightPanelGitView } = await import('./SessionRightPanelGitView');

        await renderScreen(<SessionRightPanelGitView sessionId="s1" scopeId="session:s1" />);

        expect(capturedInactiveProps).toEqual({ onReopenSession: null });
    });

    it('keeps the inactive resume state when the machine is reachable but no RPC target is available', async () => {
        capturedInactiveProps = null;
        machineReachable = true;
        machineRpcTargetAvailable = false;

        const { SessionRightPanelGitView } = await import('./SessionRightPanelGitView');

        const screen = await renderScreen(<SessionRightPanelGitView sessionId="s1" scopeId="session:s1" />);

        expect(capturedInactiveProps).toEqual({ onReopenSession: expect.any(Function) });
        expect(screen.findAllByType('SourceControlUnavailableState').length).toBe(0);
    });

    it('shows unavailable state when machine appears offline but machine RPC target is available', async () => {
        capturedInactiveProps = null;
        machineReachable = false;
        machineRpcTargetAvailable = true;
        sessionPath = '/repo';
        projectPath = '/repo';

        const { SessionRightPanelGitView } = await import('./SessionRightPanelGitView');

        const screen = await renderScreen(<SessionRightPanelGitView sessionId="s1" scopeId="session:s1" />);

        expect(capturedInactiveProps).toBeNull();
        expect(screen.findAllByType('SourceControlUnavailableState').map((node) => node.props.failure)).toEqual([{
            error: 'Remote commands are off on that computer.',
            errorCode: undefined,
            failureReason: { code: 'shared_computer_commands_off' },
        }]);
    });

    it('loads commit history when project path is available even if session metadata path is missing', async () => {
        capturedInactiveProps = null;
        machineReachable = true;
        sessionPath = null;
        projectPath = '/repo';
        activeGitSubTab = 'history';

        const { SessionRightPanelGitView } = await import('./SessionRightPanelGitView');

        await renderScreen(<SessionRightPanelGitView sessionId="s1" scopeId="session:s1" />);

        expect(loadCommitHistorySpy).toHaveBeenCalledWith({ reset: true });
    });
});
