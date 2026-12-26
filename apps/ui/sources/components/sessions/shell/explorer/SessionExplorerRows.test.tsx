import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';

import { overviewTestSession } from '../overview/sessionOverview.testkit';

vi.mock('@/text', async () => {
    const { installTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return installTextModuleMock({ translate: (key: string) => key })();
});
vi.mock('react-native-unistyles', async () => {
    const { installUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return installUnistylesMock()();
});
vi.mock('@expo/vector-icons', () => ({
    Ionicons: (props: React.Attributes & Record<string, unknown>) => React.createElement('Ionicons', props),
}));

vi.mock('@/agents/registry/AgentIcon', () => ({
    AgentIcon: (props: Record<string, unknown>) => React.createElement('AgentIcon', props),
}));

type CapturedMenu = Readonly<{
    open: boolean;
    placement?: string;
    items: ReadonlyArray<{ id: string; destructive?: boolean; testID?: string }>;
    onSelect: (id: string) => void;
}>;
const menuState = vi.hoisted(() => ({ current: null as CapturedMenu | null }));
// The popover portal is not rendered by the test renderer; the menu's items and selection are the contract.
// ContextMenu stays real: it mounts this menu only while open, anchored to the row's ⋯ button.
vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: (props: CapturedMenu & {
        onOpenChange: (open: boolean) => void;
        trigger: ((args: { open: boolean; toggle: () => void }) => React.ReactNode) | null;
    }) => {
        menuState.current = props;
        return React.createElement('DropdownMenu', null, typeof props.trigger === 'function'
            ? props.trigger({ open: props.open, toggle: () => props.onOpenChange(!props.open) })
            : null);
    },
}));

afterEach(() => {
    menuState.current = null;
    standardCleanup();
    storage.setState({ sessionListRenderables: {} } as never);
});

describe('SessionExplorerFolderRow', () => {
    it('opens and closes on press, starts a session from + and reports whether it is open', async () => {
        const { SessionExplorerFolderRow } = await import('./SessionExplorerRows');
        const onToggle = vi.fn();
        const onCreateSession = vi.fn();
        const screen = await renderScreen(
            <SessionExplorerFolderRow
                testID="folder"
                title="code"
                depth={1}
                kind="folder"
                expanded={false}
                sessionCount={2}
                activeSessionCount={1}
                onToggle={onToggle}
                onCreateSession={onCreateSession}
            />,
        );

        expect(screen.findByTestId('folder')?.props.accessibilityState).toEqual({ expanded: false });
        await screen.pressByTestIdAsync('folder');
        expect(onToggle).toHaveBeenCalledTimes(1);
        await screen.pressByTestIdAsync('folder:new-session');
        expect(onCreateSession).toHaveBeenCalledTimes(1);
        expect(onToggle).toHaveBeenCalledTimes(1);
        expect(screen.findByTestId('folder:count')).not.toBeNull();
    });

    it('shows the working spinner instead of its dot while a session below it runs a turn, and says so', async () => {
        const { SessionExplorerFolderRow } = await import('./SessionExplorerRows');
        const now = Date.now();
        const idle = overviewTestSession('idle', now);
        const busy = overviewTestSession('busy', now);
        storage.setState({ sessionListRenderables: { idle, busy } } as never);
        const screen = await renderScreen(
            <SessionExplorerFolderRow
                testID="folder"
                title="buff"
                depth={1}
                kind="folder"
                expanded={false}
                sessionCount={2}
                activeSessionCount={2}
                sessionIds={'busy\nidle'}
                dataActive
                onToggle={vi.fn()}
                onCreateSession={null}
            />,
        );
        const shows = () => ({
            working: screen.findByTestId('folder:working') !== null,
            live: screen.findByTestId('folder:live') !== null,
            label: screen.findByTestId('folder')?.props.accessibilityLabel,
        });
        expect(shows()).toEqual({ working: false, live: true, label: 'sessionsList.explorerFolderA11y' });

        await act(async () => {
            storage.setState({
                sessionListRenderables: { idle, busy: { ...busy, latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: Date.now() } },
            } as never);
        });
        expect(shows()).toEqual({ working: true, live: false, label: 'sessionsList.explorerFolderWorkingA11y' });

        await act(async () => {
            storage.setState({
                sessionListRenderables: { idle, busy: { ...busy, latestTurnStatus: 'completed', latestTurnStatusObservedAt: Date.now() } },
            } as never);
        });
        expect(shows()).toEqual({ working: false, live: true, label: 'sessionsList.explorerFolderA11y' });
    });

    it('keeps its dot while the running session waits for the user\'s answer, as that session\'s row does', async () => {
        const { SessionExplorerFolderRow } = await import('./SessionExplorerRows');
        const now = Date.now();
        storage.setState({
            sessionListRenderables: {
                asking: overviewTestSession('asking', now, {
                    latestTurnStatus: 'in_progress',
                    latestTurnStatusObservedAt: now,
                    hasPendingPermissionRequests: true,
                }),
            },
        } as never);
        const screen = await renderScreen(
            <SessionExplorerFolderRow
                testID="folder"
                title="buff"
                depth={1}
                kind="folder"
                expanded={false}
                sessionCount={1}
                activeSessionCount={1}
                sessionIds="asking"
                dataActive
                onToggle={vi.fn()}
                onCreateSession={null}
            />,
        );

        expect(screen.findByTestId('folder:working')).toBeNull();
        expect(screen.findByTestId('folder:live')).not.toBeNull();
    });

    it('shows no session count for a folder without sessions and no + where sessions cannot start', async () => {
        const { SessionExplorerFolderRow } = await import('./SessionExplorerRows');
        const screen = await renderScreen(
            <SessionExplorerFolderRow
                testID="folder"
                title="vm"
                depth={0}
                kind="machine"
                expanded
                sessionCount={0}
                activeSessionCount={0}
                onToggle={vi.fn()}
                onCreateSession={null}
            />,
        );

        expect(screen.findByTestId('folder:count')).toBeNull();
        expect(screen.findByTestId('folder:new-session')).toBeNull();
    });

    it('leads the eye from a folder\'s name to its count in a skin that does, and not to nothing', async () => {
        const { SessionExplorerFolderRow } = await import('./SessionExplorerRows');
        const { ThemeSkinContext } = await import('@/theme/skins/ThemeSkinContext');
        const { STANDARD_THEME_SKIN } = await import('@/theme/skins/themeSkin');
        const { builtInThemeSkin } = await import('@/dev/testkit/fixtures/themeSkinFixtures');
        const leader = async (skin: typeof STANDARD_THEME_SKIN, sessionCount: number) => (await renderScreen(
            <ThemeSkinContext.Provider value={skin}>
                <SessionExplorerFolderRow
                    testID="folder"
                    title="lantern"
                    depth={1}
                    kind="folder"
                    expanded={false}
                    sessionCount={sessionCount}
                    activeSessionCount={0}
                    onToggle={vi.fn()}
                    onCreateSession={null}
                />
            </ThemeSkinContext.Provider>,
        )).findByTestId('folder:leader');

        expect(await leader(builtInThemeSkin('printDark'), 3)).not.toBeNull();
        expect(await leader(builtInThemeSkin('printDark'), 0)).toBeNull();
        expect(await leader(STANDARD_THEME_SKIN, 3)).toBeNull();
    });

    it('says when a folder is gone from its machine, and only then', async () => {
        const { SessionExplorerFolderRow } = await import('./SessionExplorerRows');
        const render = async (missing: boolean) => await renderScreen(
            <SessionExplorerFolderRow
                testID="folder"
                title="vm"
                depth={1}
                kind="folder"
                expanded
                sessionCount={4}
                activeSessionCount={1}
                onToggle={vi.fn()}
                onCreateSession={vi.fn()}
                missing={missing}
            />,
        );
        const gone = await render(true);
        expect(gone.findByTestId('folder:missing')).not.toBeNull();
        expect(gone.findByTestId('folder')?.props.accessibilityLabel).toBe('sessionsList.explorerMissingFolderA11y');
        expect(gone.findByTestId('folder:count')).not.toBeNull();

        const present = await render(false);
        expect(present.findByTestId('folder:missing')).toBeNull();
        expect(present.findByTestId('folder')?.props.accessibilityLabel).toBe('sessionsList.explorerFolderA11y');
    });

    function folderActions() {
        return {
            newSession: { machineId: 'm1', preferredAgentId: 'claude' as const, start: vi.fn() },
            onNewFolder: vi.fn(),
            onCopyPath: vi.fn(),
            onOpenAsTop: vi.fn(),
            onRefresh: vi.fn(),
            onRename: vi.fn(),
            onDelete: vi.fn(),
        };
    }

    it('offers the folder menu from ⋯, VS Code style with Delete last in red, and runs the picked action', async () => {
        const { SessionExplorerFolderRow } = await import('./SessionExplorerRows');
        const actions = folderActions();
        const screen = await renderScreen(
            <SessionExplorerFolderRow
                testID="folder"
                title="code"
                depth={1}
                kind="folder"
                expanded
                sessionCount={0}
                activeSessionCount={0}
                onToggle={vi.fn()}
                onCreateSession={vi.fn()}
                folderActions={actions}
            />,
        );

        await screen.pressByTestIdAsync('folder:menu');
        expect(menuState.current?.open).toBe(true);
        expect(menuState.current?.items.map((item) => [item.id, item.destructive === true])).toEqual([
            ['new-session:claude', false],
            ['new-folder', false],
            ['copy-path', false],
            ['open-as-top', false],
            ['refresh', false],
            ['rename-folder', false],
            ['delete-folder', true],
        ]);
        menuState.current?.onSelect('new-session:claude');
        expect(actions.newSession.start).toHaveBeenCalledWith('claude');
        menuState.current?.onSelect('rename-folder');
        menuState.current?.onSelect('delete-folder');
        expect([actions.onRename.mock.calls.length, actions.onDelete.mock.calls.length]).toEqual([1, 1]);
    });

    it('opens the same menu from a long press, leaves out what a top folder cannot do, and has none without actions', async () => {
        const { SessionExplorerFolderRow } = await import('./SessionExplorerRows');
        const top = await renderScreen(
            <SessionExplorerFolderRow
                testID="top"
                title="~"
                depth={0}
                kind="root"
                expanded
                sessionCount={0}
                activeSessionCount={0}
                onToggle={vi.fn()}
                onCreateSession={vi.fn()}
                folderActions={{ ...folderActions(), onOpenAsTop: null, onRename: null, onDelete: null }}
            />,
        );
        await act(async () => {
            top.findByTestId('top')?.props.onLongPress();
        });
        expect(menuState.current?.placement).toBe('bottom');
        expect(menuState.current?.items.map((item) => item.id)).toEqual(['new-session:claude', 'new-folder', 'copy-path', 'refresh']);

        const other = await renderScreen(
            <SessionExplorerFolderRow
                testID="other"
                title="Other locations"
                depth={0}
                kind="other"
                expanded
                sessionCount={1}
                activeSessionCount={0}
                onToggle={vi.fn()}
                onCreateSession={null}
            />,
        );
        expect(other.findByTestId('other:menu')).toBeNull();
        expect(other.findByTestId('other')?.props.onLongPress).toBeUndefined();
    });
});

describe('SessionExplorerFileRow', () => {
    it('opens the file on press and offers copy path, download, rename and a red delete', async () => {
        const { SessionExplorerFileRow } = await import('./SessionExplorerRows');
        const onOpen = vi.fn();
        const actions = {
            newSession: null,
            onNewFolder: null,
            onOpenAsTop: null,
            onRefresh: null,
            onCopyPath: vi.fn(),
            onDownload: vi.fn(),
            onRename: vi.fn(),
            onDelete: vi.fn(),
        };
        const screen = await renderScreen(
            <SessionExplorerFileRow testID="file" title="README.md" depth={2} onOpen={onOpen} fileActions={actions} />,
        );

        await screen.pressByTestIdAsync('file');
        expect(onOpen).toHaveBeenCalledTimes(1);
        await screen.pressByTestIdAsync('file:menu');
        expect(menuState.current?.items.map((item) => [item.id, item.destructive === true])).toEqual([
            ['copy-path', false],
            ['download', false],
            ['rename-folder', false],
            ['delete-folder', true],
        ]);
        expect(menuState.current?.items.find((item) => item.id === 'download')?.testID).toBe('session-explorer-file-download');
        menuState.current?.onSelect('download');
        expect(actions.onDownload).toHaveBeenCalledTimes(1);
    });
});

describe('SessionExplorerStatusRow', () => {
    it('retries a folder that could not be listed', async () => {
        const { SessionExplorerStatusRow } = await import('./SessionExplorerRows');
        const onRetry = vi.fn();
        const screen = await renderScreen(
            <SessionExplorerStatusRow testID="status" status="error" depth={1} onRetry={onRetry} />,
        );

        await screen.pressByTestIdAsync('status');
        expect(onRetry).toHaveBeenCalledTimes(1);
    });
});
