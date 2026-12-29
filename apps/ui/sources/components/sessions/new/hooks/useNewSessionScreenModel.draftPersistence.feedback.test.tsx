import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { getSessionDraftSnapshot, writeNewSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';

import {
    activeServerAccountScopeState,
    allMachinesState,
    enableAutomaticDraftSaving,
    persistedDraft,
    replaceRepositoryDraftFromPersistedFixture,
    resetDraftPersistenceState,
    searchParamsState,
    settleNewSessionScreenModel,
    tempSessionDataState,
    TEST_DRAFT_ID,
    useCreateNewSessionArgsRef,
    useNewSessionScreenModelModulePromise,
} from './__tests__/draftPersistenceTestEnvironment';

const SCOPE = { serverId: 'server-a', accountId: 'account-a' };
const LIMIT = 60;

type Model = ReturnType<Awaited<typeof useNewSessionScreenModelModulePromise>['useNewSessionScreenModel']>;

/**
 * The page saves what is chosen on it in its draft, and takes over what it finds there. Both happen in effects of the
 * same drawing, so one must not write back what the other is just replacing: the two values would chase each other.
 */
describe('useNewSessionScreenModel (its own draft)', () => {
    let model: Model;
    let draws = 0;
    /** What a browser hands over between a drawing's effects and the next drawing: here, the first typed text. */
    let typedMeanwhile: string | null = null;

    const simple = () => {
        if (model.variant !== 'simple') throw new Error('Expected the simple composer');
        return model.simpleProps;
    };
    /** What a start would use now. */
    const chosen = () => {
        const { selectedMachineId, selectedPath } = useCreateNewSessionArgsRef.current as { selectedMachineId: string | null; selectedPath: string };
        return { machineId: selectedMachineId, directory: selectedPath };
    };
    const savedDocument = () => getSessionDraftSnapshot(SCOPE, { kind: 'newSession', draftId: TEST_DRAFT_ID })?.document;
    const saved = () => {
        const target = savedDocument()?.target;
        const authoring = target?.kind === 'newSession' ? target.authoring as Record<string, { value: unknown }> : {};
        return { machineId: authoring.machineId?.value, directory: authoring.directory?.value };
    };

    async function openPage(): Promise<() => Promise<void>> {
        const { useNewSessionScreenModel } = await useNewSessionScreenModelModulePromise;
        draws = 0;
        function Page() {
            draws += 1;
            if (draws > LIMIT) throw new Error(`The page was drawn ${LIMIT} times and does not come to rest`);
            model = useNewSessionScreenModel({ draftId: TEST_DRAFT_ID });
            React.useEffect(() => {
                const text = typedMeanwhile;
                typedMeanwhile = null;
                if (text !== null) simple().setSessionPrompt?.(text);
            });
            return null;
        }
        const screen = await renderScreen(React.createElement(Page));
        return async () => {
            await screen.update(React.createElement(Page));
            await settleNewSessionScreenModel();
        };
    }

    const machine = (homeDir: string | null) => [{
        id: 'machine-1',
        metadata: homeDir ? { displayName: 'One', host: 'one', homeDir } : null,
    }] as typeof allMachinesState.value;

    beforeEach(async () => {
        await resetDraftPersistenceState();
        enableAutomaticDraftSaving();
        typedMeanwhile = null;
        vi.useFakeTimers();
    });

    afterEach(() => {
        standardCleanup();
        vi.useRealTimers();
    });

    it('starts in the home folder when the first message was typed before that folder was known', async () => {
        allMachinesState.value = machine(null);
        const redraw = await openPage();
        await act(async () => { simple().setSessionPrompt?.('first message'); });
        await redraw();

        allMachinesState.value = machine('/home/one');
        await redraw();

        expect(chosen()).toEqual({ machineId: 'machine-1', directory: '/home/one' });
        expect(saved()).toEqual({ machineId: 'machine-1', directory: '/home/one' });
    });

    it('comes to rest when the first message is typed just as the home folder becomes known', async () => {
        allMachinesState.value = machine(null);
        const redraw = await openPage();

        allMachinesState.value = machine('/home/one');
        typedMeanwhile = 'first message';
        await redraw();
        // The folder came in the same drawing as the draft with the message, so it is saved after the usual wait.
        await settleNewSessionScreenModel({ advanceTimersMs: 3_000 });

        expect(chosen()).toEqual({ machineId: 'machine-1', directory: '/home/one' });
        expect(saved()).toEqual({ machineId: 'machine-1', directory: '/home/one' });
    });

    it('takes over a draft that is read after the page was opened', async () => {
        await replaceRepositoryDraftFromPersistedFixture();
        activeServerAccountScopeState.value = null;
        const redraw = await openPage();
        expect(chosen()).toEqual({ machineId: 'machine-1', directory: '/home/one' });

        activeServerAccountScopeState.value = SCOPE;
        await redraw();

        expect(chosen()).toEqual({ machineId: persistedDraft.selectedMachineId, directory: persistedDraft.selectedPath });
        expect(saved()).toEqual(chosen());
    });

    it.each(['hello', 'written there'])('takes over what was chosen in the same draft on another device (message: %s)', async (text) => {
        persistedDraft.checkoutCreationDraft = null;
        await replaceRepositoryDraftFromPersistedFixture();
        const redraw = await openPage();
        expect(chosen()).toEqual({ machineId: persistedDraft.selectedMachineId, directory: persistedDraft.selectedPath });

        await act(async () => {
            writeNewSessionDraft({
                scope: SCOPE,
                draftId: TEST_DRAFT_ID,
                patch: { text, authoring: {
                    machineId: 'machine-1',
                    directory: '/home/one/project',
                    checkoutCreationDraft: { kind: 'git_worktree', displayName: 'feature/other', baseRef: 'main' },
                } },
                materializationIntent: 'userEdit',
            });
        });
        await redraw();

        expect(simple().promptStore?.getPrompt()).toBe(text);
        expect(savedDocument()?.composer.text.value).toBe(text);
        expect(chosen()).toEqual({ machineId: 'machine-1', directory: '/home/one/project' });
        expect(saved()).toEqual(chosen());
    });

    it('starts in the computer\'s own folder when it was opened with prepared data that name none', async () => {
        searchParamsState.value = { dataId: 'prepared' };
        tempSessionDataState.value = { machineId: 'machine-2', prompt: 'hello', replacePersistedDraftSelections: true };
        await openPage();

        expect(chosen()).toEqual({ machineId: 'machine-2', directory: '/home/two' });
    });
});
