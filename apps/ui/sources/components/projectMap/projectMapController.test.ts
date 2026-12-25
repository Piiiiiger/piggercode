import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RPC_METHODS } from '@piggercode/protocol/rpc';

import { getPersistenceStorage } from '@/sync/domains/state/persistence';
import type { ProjectMapNode } from '@piggercode/protocol';

import { readProjectMapDeviceRecord } from './file/projectMapDeviceRecord';
import { createProjectMapTestMachine } from './projectMapTestHelpers';

const machine = vi.hoisted(() => ({ rpc: null as null | ((request: unknown) => Promise<unknown>) }));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: (request: unknown) => machine.rpc!(request),
}));

const { createProjectMapController } = await import('./projectMapController');

const target = { serverId: 's1', machineId: 'm1', folder: '/w/app' };
const FILE = '/w/app/.piggercode/project-map.md';
const MAP = '# A\n\n- 甲：管甲\n  - [ ] 甲一\n- 乙\n';
/** The same map after somebody else changed it: a description is another one. */
const THEIRS = '# A\n\n- 甲：换了说法\n  - [x] 甲一 `src/one.ts`\n- 乙\n';
/** And after an agent did what it is asked to: it ticked a to-do and said where that is. */
const TICKED = '# A\n\n- 甲：管甲\n  - [x] 甲一 `src/one.ts`\n- 乙\n';
let computer: ReturnType<typeof createProjectMapTestMachine>;

function use(initial: Parameters<typeof createProjectMapTestMachine>[0]) {
    computer = createProjectMapTestMachine(initial);
    machine.rpc = computer.rpc as never;
}

/** The computer does not answer when the file is read next. */
function noAnswer() {
    computer.beforeNext(RPC_METHODS.READ_FILE, () => ({ success: false, error: 'not answering' }));
    computer.beforeNext(RPC_METHODS.STAT_FILE, () => ({ success: false, error: 'not answering' }));
}

/** The next answer to a read comes when the returned function is called, and says what that is given. */
function lateAnswer(): (text: string) => void {
    let answer: (value: unknown) => void = () => {};
    computer.beforeNext(RPC_METHODS.READ_FILE, () => new Promise((resolve) => { answer = resolve; }));
    return (text) => answer({ success: true, content: Buffer.from(text).toString('base64') });
}

/** Long enough for the in-memory computer to answer everything it was asked. */
const idle = () => new Promise((resolve) => { setTimeout(resolve, 0); });

type Controller = ReturnType<typeof createProjectMapController>;
const state = (controller: Controller) => controller.store.getState();
const item = (controller: Controller, name: string): ProjectMapNode => {
    const walk = (node: ProjectMapNode): ProjectMapNode | null => (node.name === name ? node : node.children.map(walk).find(Boolean) ?? null);
    const found = walk(state(controller).doc.root);
    if (!found) throw new Error(`no item ${name}`);
    return found;
};
const names = (controller: Controller) => state(controller).doc.root.children.map((node) => node.name);
/** Changes the map as a text, and applies that. */
const writeAsText = async (controller: Controller, text: string) => {
    await controller.openText();
    controller.typeText(text);
    controller.applyText();
};
/** Lets a save that has started, and every one it leads to, come to its end. */
const saved = (controller: Controller) => controller.makeSure();

async function open(): Promise<Controller> {
    const controller = createProjectMapController(target);
    await controller.open();
    return controller;
}

beforeEach(() => {
    getPersistenceStorage().clearAll();
    use({ files: { [FILE]: MAP } });
});

describe('opening the project map', () => {
    it('shows the file, and says nothing of earlier versions the first time', async () => {
        const controller = createProjectMapController(target);
        expect(state(controller).phase).toBe('loading');
        await controller.open();
        expect(state(controller)).toMatchObject({ phase: 'ready', text: MAP, editable: true, earlier: null, save: { kind: 'idle' }, canUndo: false });
        expect(names(controller)).toEqual(['甲', '乙']);
        expect(computer.writes()).toEqual([]);
    });

    it('reads the file once, also when the page is looked at just before', async () => {
        const controller = createProjectMapController(target);
        await controller.reread();
        await controller.open();
        await idle();
        expect(state(controller).phase).toBe('ready');
        expect(computer.calls.map((call) => call.method)).toEqual([RPC_METHODS.READ_FILE]);
    });

    it('says there is no map only when the computer found none, and can look again after a failure', async () => {
        computer.removeFile(FILE);
        const controller = createProjectMapController(target);
        noAnswer();
        await controller.open();
        expect(state(controller)).toMatchObject({ phase: 'failed', failure: 'not answering' });
        await controller.open();
        expect(state(controller)).toMatchObject({ phase: 'nothing', earlier: null });
        // Written meanwhile, by the agent that was asked to: looking again finds it.
        computer.setFile(FILE, MAP);
        await controller.reread();
        expect(state(controller)).toMatchObject({ phase: 'ready', earlier: null });
    });
});

describe('changing the project map', () => {
    it('saves each finished change, and undo and redo as well', async () => {
        const controller = await open();
        controller.setKind(item(controller, '乙').id, 'done');
        expect(await saved(controller)).toBe(true);
        expect(computer.readText(FILE)).toBe('# A\n\n- 甲：管甲\n  - [ ] 甲一\n- [x] 乙\n');
        expect(state(controller).save).toEqual({ kind: 'saved' });

        controller.undo();
        await saved(controller);
        expect(computer.readText(FILE)).toBe(MAP);
        expect(state(controller)).toMatchObject({ canUndo: false, canRedo: true });
        controller.redo();
        await saved(controller);
        expect(computer.readText(FILE)).toContain('- [x] 乙');
    });

    it('lets the card follow the typing and writes once, when it is finished', async () => {
        const controller = await open();
        const { id } = item(controller, '甲');
        controller.type(id, 'desc', ' 管');
        expect(controller.type(id, 'desc', ' 管甲\n和丙 ')).toBe('管甲 和丙');
        expect(item(controller, '甲').desc).toBe('管甲 和丙');
        await idle();
        expect(computer.writes()).toEqual([]);
        await saved(controller);
        expect(computer.writes()).toEqual([FILE]);
        expect(computer.readText(FILE)).toContain('- 甲：管甲 和丙\n');
        controller.undo();
        await saved(controller);
        expect(computer.readText(FILE)).toBe(MAP);
        expect(state(controller).canUndo).toBe(false);
    });

    it('leaves the file alone when nothing changed in the end, whatever its layout', async () => {
        const loose = '# A\n* 甲: 管甲\n* 乙\n';
        use({ files: { [FILE]: loose } });
        const controller = await open();
        const { id } = item(controller, '甲');
        controller.type(id, 'name', '甲甲');
        controller.type(id, 'name', '甲');
        await saved(controller);
        expect(computer.writes()).toEqual([]);
        expect(state(controller)).toMatchObject({ text: loose, canUndo: false });
    });

    it('adds an item only once it has a name', async () => {
        const controller = await open();
        const beside = item(controller, '甲').id;
        controller.select(beside);
        controller.addBelow(beside);
        expect(state(controller).namingId).not.toBeNull();
        controller.typeName('  ');
        controller.finishNaming(true);
        expect(names(controller)).toEqual(['甲', '乙']);
        expect(state(controller)).toMatchObject({ namingId: null, selectedId: beside, canUndo: false });
        await saved(controller);
        expect(computer.writes()).toEqual([]);

        controller.addBelow(beside);
        controller.typeName('新的');
        controller.finishNaming(true);
        expect(state(controller).selectedId).toBe(item(controller, '新的').id);
        await saved(controller);
        expect(computer.readText(FILE)).toBe('# A\n\n- 甲：管甲\n  - [ ] 甲一\n- [ ] 新的\n- 乙\n');

        controller.addInside(item(controller, '乙').id);
        controller.typeName('乙一');
        controller.select(beside); // choosing another item finishes the name that was being typed
        await saved(controller);
        expect(computer.readText(FILE)).toContain('- 乙\n  - [ ] 乙一\n');
    });

    it('shows a name everywhere while it is typed on a card, and the old one again when it is given up', async () => {
        use({ files: { [FILE]: MAP } });
        const controller = createProjectMapController(target);
        await controller.open();
        const { id } = item(controller, '乙');
        controller.startNaming(id);
        controller.typeName('乙 二 ');
        expect(names(controller)).toEqual(['甲', '乙 二']);
        controller.finishNaming(false);
        expect(names(controller)).toEqual(['甲', '乙']);

        controller.startNaming(id);
        controller.typeName('');
        controller.finishNaming(true); // no name is no new name
        expect(names(controller)).toEqual(['甲', '乙']);
        expect(state(controller)).toMatchObject({ namingId: null, selectedId: id, canUndo: false });
        await saved(controller);
        expect(computer.writes()).toEqual([]);
    });

    it('takes an item off the map and chooses the one next to it', async () => {
        const controller = await open();
        controller.remove(item(controller, '甲').id);
        expect(state(controller).selectedId).toBe(item(controller, '乙').id);
        controller.remove(item(controller, '乙').id);
        expect(state(controller).selectedId).toBe(state(controller).doc.root.id);
        await saved(controller);
        expect(computer.readText(FILE)).toBe('# A\n');
    });

    it('folds a branch around the chosen item, and unfolds it for a new one', async () => {
        const controller = await open();
        const branch = item(controller, '甲').id;
        controller.select(item(controller, '甲一').id);
        controller.toggleFold(branch);
        expect(state(controller)).toMatchObject({ selectedId: branch });
        expect(state(controller).foldedIds.has(branch)).toBe(true);
        controller.addInside(branch);
        expect(state(controller).foldedIds.has(branch)).toBe(false);
    });

    it('writes the text view word for word', async () => {
        const controller = await open();
        const text = '# A\n* 甲\n\n\n* 丙\n';
        await writeAsText(controller, text);
        expect(names(controller)).toEqual(['甲', '丙']);
        await saved(controller);
        expect(computer.readText(FILE)).toBe(text);
        controller.undo();
        await saved(controller);
        expect(computer.readText(FILE)).toBe(MAP);
    });

    it('writes the newest version when more is changed while a save is on its way', async () => {
        const controller = await open();
        computer.beforeNext(RPC_METHODS.WRITE_FILE, () => { controller.setKind(item(controller, '甲').id, 'todo'); });
        controller.setKind(item(controller, '乙').id, 'todo');
        expect(await saved(controller)).toBe(true);
        expect(computer.readText(FILE)).toBe('# A\n\n- [ ] 甲：管甲\n  - [ ] 甲一\n- [ ] 乙\n');
        expect(state(controller).save).toEqual({ kind: 'saved' });
    });
});

describe('a map that cannot be written back as it is', () => {
    it('is shown, and changed only through its text', async () => {
        const open_block = '# A\n\n- 甲\n\n  ```\n  x\n\n- 乙\n';
        use({ files: { [FILE]: open_block } });
        const controller = await open();
        expect(state(controller).editable).toBe(false);
        controller.setKind(item(controller, '甲').id, 'todo');
        controller.addInside(item(controller, '甲').id);
        expect(await saved(controller)).toBe(true);
        expect(computer.readText(FILE)).toBe(open_block);

        await writeAsText(controller, open_block.replace('  x\n', '  x\n  ```\n'));
        expect(state(controller).editable).toBe(true);
        expect(await saved(controller)).toBe(true);
        expect(names(controller)).toEqual(['甲', '乙']);
    });
});

describe('a map that was changed elsewhere', () => {
    async function conflict() {
        const controller = await open();
        computer.setFile(FILE, THEIRS);
        controller.setKind(item(controller, '乙').id, 'todo');
        expect(await saved(controller)).toBe(false);
        expect(state(controller).save).toMatchObject({ kind: 'conflict', theirs: { text: THEIRS } });
        expect(computer.readText(FILE)).toBe(THEIRS);
        return controller;
    }

    it('is never written over; the version in the file can be taken, and one’s own is kept to read', async () => {
        const controller = await conflict();
        const mine = state(controller).text;
        controller.takeTheirs();
        expect(state(controller)).toMatchObject({ text: THEIRS, earlier: mine, canUndo: false });
        expect(await saved(controller)).toBe(true);
        expect(computer.readText(FILE)).toBe(THEIRS);
    });

    it('can be replaced on purpose, once more only over the version that was shown', async () => {
        const controller = await conflict();
        const mine = state(controller).text;
        const newer = `${THEIRS}- 丁\n`;
        computer.setFile(FILE, newer);
        await controller.keepMine();
        expect(state(controller).save).toMatchObject({ kind: 'conflict', theirs: { text: newer } });
        expect(computer.readText(FILE)).toBe(newer);
        await controller.keepMine();
        expect(computer.readText(FILE)).toBe(mine);
        expect(state(controller)).toMatchObject({ save: { kind: 'saved' }, earlier: newer });
    });

    it('is no conflict when the file already says the same', async () => {
        const controller = await open();
        computer.beforeNext(RPC_METHODS.READ_FILE, () => ({ success: false, error: 'not answering' }));
        controller.setKind(item(controller, '乙').id, 'todo'); // written, but it could not be read back
        expect(await saved(controller)).toBe(false);
        expect(state(controller).save).toEqual({ kind: 'failed', message: 'not answering' });
        expect(await saved(controller)).toBe(true);
        expect(state(controller).save).toEqual({ kind: 'saved' });
    });

    it('is shown when the page is looked at again, with the choice kept and the version before it to read', async () => {
        const controller = await open();
        const chosen = item(controller, '乙').id;
        controller.setKind(chosen, 'todo');
        await saved(controller);
        controller.select(chosen);
        const before = state(controller).text;
        computer.setFile(FILE, THEIRS);
        await controller.reread();
        expect(state(controller)).toMatchObject({ text: THEIRS, earlier: before, selectedId: chosen, canUndo: false });
        controller.putEarlierAway();
        await controller.reread();
        expect(state(controller).earlier).toBeNull();
    });

    it('is a conflict when an edit here is not in the file yet', async () => {
        const controller = await open();
        computer.beforeNext(RPC_METHODS.WRITE_FILE, () => ({ success: false, error: 'not answering' }));
        controller.setKind(item(controller, '乙').id, 'todo');
        expect(await saved(controller)).toBe(false);
        computer.setFile(FILE, THEIRS);
        await controller.reread();
        expect(state(controller).save).toMatchObject({ kind: 'conflict', theirs: { text: THEIRS } });
    });

    it('does not disturb typing: the save that follows finds the change', async () => {
        const controller = await open();
        controller.type(item(controller, '乙').id, 'desc', '正在写');
        computer.setFile(FILE, THEIRS);
        await controller.reread();
        expect(item(controller, '乙').desc).toBe('正在写');
        expect(await saved(controller)).toBe(false);
        expect(state(controller).save.kind).toBe('conflict');
    });

    it('is shown as soon as what was in the way is over', async () => {
        const inTheWay: Record<string, () => Promise<Readonly<{ controller: Controller; end: () => void }>>> = {
            'a name that is given up': async () => {
                const controller = await open();
                controller.startNaming(item(controller, '乙').id);
                return { controller, end: () => controller.finishNaming(false) };
            },
            'typing that changes nothing': async () => {
                const controller = await open();
                controller.type(item(controller, '乙').id, 'desc', '');
                return { controller, end: () => { void controller.settleAndSave(); } };
            },
            'the first look, still on its way': async () => {
                const controller = createProjectMapController(target);
                const answer = lateAnswer();
                void controller.open();
                await idle();
                return { controller, end: () => answer(MAP) };
            },
            'another look, begun before': async () => {
                const controller = await open();
                const answer = lateAnswer();
                void controller.reread();
                await idle();
                controller.startNaming(item(controller, '乙').id);
                controller.finishNaming(false);
                controller.startNaming(item(controller, '乙').id);
                return { controller, end: () => { answer(MAP); void idle().then(() => controller.finishNaming(false)); } };
            },
            'a save that is read back': async () => {
                const controller = await open();
                const answer = lateAnswer();
                controller.setKind(item(controller, '乙').id, 'todo');
                await idle();
                const written = computer.readText(FILE)!;
                return { controller, end: () => answer(written) };
            },
            'its text, open to be changed': async () => {
                const controller = await open();
                await controller.openText();
                return { controller, end: controller.closeText };
            },
        };
        for (const [what, start] of Object.entries(inTheWay)) {
            getPersistenceStorage().clearAll();
            use({ files: { [FILE]: MAP } });
            const { controller, end } = await start();
            const shown = state(controller).text;
            computer.setFile(FILE, THEIRS);
            await controller.reread();
            expect(state(controller).text, what).toBe(shown);
            end();
            await vi.waitFor(() => expect(state(controller), what).toMatchObject({ phase: 'ready', text: THEIRS }));
            expect(state(controller).save.kind, what).not.toBe('conflict');
        }
    });

    it('keeps what the user gave up for it, whatever is changed elsewhere after that, until they put it away', async () => {
        const controller = await conflict();
        const mine = state(controller).text;
        computer.setFile(FILE, `${THEIRS}- 丙\n`);
        await controller.reread(); // not while there is a choice to make
        expect(state(controller).save).toMatchObject({ kind: 'conflict', theirs: { text: THEIRS } });
        controller.takeTheirs();
        await idle();
        expect(state(controller).text).toBe(`${THEIRS}- 丙\n`);
        expect(state(controller).earlier).toContain(mine);

        computer.setFile(FILE, `${THEIRS}- 丁\n`);
        const later = await open();
        expect(state(later).text).toBe(`${THEIRS}- 丁\n`);
        expect(state(later).earlier).toContain(mine);
        // Of the versions that came from elsewhere there is only the last one.
        expect(state(later).earlier).toContain(`${THEIRS}- 丙\n`);
        expect(state(later).earlier!.split('# A\n')).toHaveLength(3);
        later.putEarlierAway();
        computer.setFile(FILE, THEIRS);
        await later.reread();
        expect(state(later).earlier).toBe(`${THEIRS}- 丁\n`);
    });

    it('keeps what the user gave up for it beside the map itself when the file is gone after that', async () => {
        for (const isClosed of [false, true]) {
            getPersistenceStorage().clearAll();
            use({ files: { [FILE]: MAP } });
            const controller = await conflict();
            const mine = state(controller).text;
            controller.takeTheirs();
            await idle();
            computer.removeFile(FILE);
            if (!isClosed) await controller.reread();
            for (const page of [isClosed ? await open() : controller, await open()]) {
                expect(state(page).phase).toBe('nothing');
                expect(state(page).earlier).toContain(THEIRS);
                expect(state(page).earlier).toContain(mine);
            }
            // A map that is written anew, and changed again, takes nothing of it away.
            computer.setFile(FILE, '# B\n');
            const again = await open();
            computer.setFile(FILE, '# C\n');
            await again.reread();
            expect(state(again)).toMatchObject({ phase: 'ready', text: '# C\n' });
            expect(state(again).earlier).toContain(mine);
            again.putEarlierAway();
            expect(state(await open()).earlier).toBeNull();
        }
    });

    it('keeps what the user gave up also when the file said just that for a while', async () => {
        const controller = await conflict();
        const mine = state(controller).text;
        controller.takeTheirs();
        await idle();
        for (const there of [mine, `${THEIRS}- 丙\n`, `${THEIRS}- 丁\n`]) {
            computer.setFile(FILE, there);
            await controller.reread();
            expect(state(controller).text).toBe(there);
        }
        expect(state(controller).earlier).toContain(mine);
        expect(state(await open()).earlier).toContain(mine);
    });

    it('keeps showing the map when it cannot be read again, and offers its text when the file is gone', async () => {
        const controller = await open();
        noAnswer();
        await controller.reread();
        expect(state(controller)).toMatchObject({ phase: 'ready', text: MAP, rereadFailure: 'not answering' });
        await controller.reread();
        expect(state(controller).rereadFailure).toBeNull();
        noAnswer();
        await controller.reread();
        controller.setKind(item(controller, '乙').id, 'todo'); // saving that reads the file again too
        expect(await saved(controller)).toBe(true);
        expect(state(controller).rereadFailure).toBeNull();
        controller.undo();
        expect(await saved(controller)).toBe(true);
        computer.removeFile(FILE);
        await controller.reread();
        expect(state(controller)).toMatchObject({ phase: 'nothing', earlier: MAP });
    });

    it('starts nothing with a map that could not be read again, until it was looked at once more', async () => {
        const controller = await open();
        noAnswer();
        await controller.reread();
        noAnswer();
        expect(await saved(controller)).toBe(false);
        computer.setFile(FILE, THEIRS);
        expect(await saved(controller)).toBe(false); // what was to be started was about the map as it was before
        expect(state(controller)).toMatchObject({ text: THEIRS, earlier: MAP, rereadFailure: null });
        expect(await saved(controller)).toBe(true);
    });

    it('is looked at once more before something is started from it', async () => {
        const controller = await open();
        computer.setFile(FILE, THEIRS); // while this page stays in sight
        expect(await controller.makeSure()).toBe(false);
        expect(state(controller)).toMatchObject({ text: THEIRS, earlier: MAP });
        expect(await controller.makeSure()).toBe(true);
    });

    it('keeps what is being typed as well when something that is no map took its place', async () => {
        const controller = await open();
        controller.setKind(item(controller, '乙').id, 'todo');
        controller.type(item(controller, '甲').id, 'note', '还没打完');
        computer.setFile(FILE, Buffer.from([0xff, 0xfe, 0x00])); // the save of the first is on its way
        await idle();
        expect(state(controller).phase).toBe('notText');
        expect(state(controller).earlier).toContain('- [ ] 乙');
        expect(state(controller).earlier).toContain('还没打完');
    });

    it('asks nothing when the edit was undone before the file was found to be another one', async () => {
        const controller = await open();
        controller.setKind(item(controller, '乙').id, 'todo');
        computer.setFile(FILE, THEIRS); // the save of that is on its way, and will be refused
        controller.undo();
        expect(await saved(controller)).toBe(false);
        expect(state(controller)).toMatchObject({ text: THEIRS, earlier: MAP, save: { kind: 'idle' } });
        expect(await saved(controller)).toBe(true);
    });

    it('is still the choice of the user after the edit here was undone', async () => {
        const controller = await conflict();
        controller.undo();
        expect(state(controller).text).toBe(MAP);
        expect(await saved(controller)).toBe(false); // the map says what the file said before: nothing to start a session with
        controller.takeTheirs();
        expect(await saved(controller)).toBe(true);
        expect(state(controller)).toMatchObject({ text: THEIRS, earlier: MAP });
    });

    it('is noticed after the page was closed, until the earlier version is put away', async () => {
        await open();
        computer.setFile(FILE, THEIRS);
        expect(state(await open())).toMatchObject({ text: THEIRS, earlier: MAP });
        const again = await open();
        expect(state(again).earlier).toBe(MAP);
        again.putEarlierAway();
        expect(state(await open()).earlier).toBeNull();
    });

    it('says nothing of the version before it when an agent only ticked a to-do, or added to the map', async () => {
        const controller = await open();
        computer.setFile(FILE, TICKED);
        await controller.reread();
        expect(state(controller)).toMatchObject({ text: TICKED, earlier: null });
        computer.setFile(FILE, `${TICKED}- 丙：新的\n`);
        expect(state(await open())).toMatchObject({ text: `${TICKED}- 丙：新的\n`, earlier: null }); // the same after the page was closed
    });

    it('goes on offering what was left out while the map only grows, until that is back in it', async () => {
        const controller = await open();
        for (const without of ['# A\n\n- 甲：管甲\n', '# A\n\n- 甲：管甲\n- 丙\n']) {
            computer.setFile(FILE, without);
            await controller.reread();
            expect(state(controller)).toMatchObject({ text: without, earlier: MAP });
        }
        computer.setFile(FILE, `${TICKED}- 丙\n`);
        await controller.reread();
        expect(state(controller)).toMatchObject({ text: `${TICKED}- 丙\n`, earlier: null });
        expect(state(await open()).earlier).toBeNull();
    });

    it('does not take away what the user wrote and gave up, whatever the file says later', async () => {
        const controller = await conflict();
        const mine = state(controller).text;
        controller.takeTheirs();
        computer.setFile(FILE, mine);
        await controller.reread();
        expect(state(controller).earlier).toContain(mine);
        controller.putEarlierAway();
        expect(state(await open()).earlier).toBeNull();
    });

    it('can still be compared with the version before it that app 0.3.93 kept', async () => {
        const record = { seen: null, earlier: THEIRS, unsaved: null };
        getPersistenceStorage().set('project-map-v1:["s1","m1","/w/app"]', JSON.stringify(record));
        expect(state(await open())).toMatchObject({ phase: 'ready', text: MAP, earlier: THEIRS });
    });
});

describe('the text of the map while it is changed', () => {
    const TYPED = `${MAP}- 丙\n`;
    /** Types it, and closes the page before it is applied. */
    async function leaveUnfinished() {
        const controller = await open();
        await controller.openText();
        controller.typeText(TYPED);
        await controller.settleAndSave();
        expect(state(controller)).toMatchObject({ text: MAP, draft: TYPED });
        expect(computer.writes()).toEqual([]);
    }

    it('is still there after the page was closed, and gets into the file only when it is applied', async () => {
        await leaveUnfinished();
        const controller = await open();
        expect(state(controller)).toMatchObject({ text: MAP, draft: TYPED });
        controller.applyText();
        expect(await saved(controller)).toBe(true);
        expect(computer.readText(FILE)).toBe(TYPED);
        expect(state(await open())).toMatchObject({ text: TYPED, draft: null, earlier: null });
    });

    it('is on the device while it is typed, for when the app ends before the page is left', async () => {
        const controller = await open();
        await controller.openText();
        controller.typeText(TYPED);
        expect(state(await open())).toMatchObject({ text: MAP, draft: TYPED });
        controller.closeText();
        expect(state(await open()).draft).toBeNull();
    });

    it('is gone once the user does not want it', async () => {
        await leaveUnfinished();
        const controller = await open();
        controller.closeText();
        expect(state(controller)).toMatchObject({ text: MAP, draft: null });
        expect(state(await open()).draft).toBeNull();
    });

    it('is not opened again when nothing was typed', async () => {
        const controller = await open();
        await controller.openText();
        await controller.settleAndSave();
        expect(state(await open()).draft).toBeNull();
    });

    it('is not written over a file that was changed meanwhile: the user chooses', async () => {
        await leaveUnfinished();
        computer.setFile(FILE, THEIRS);
        const controller = await open();
        expect(state(controller).draft).toBe(TYPED);
        controller.applyText();
        expect(await saved(controller)).toBe(false);
        expect(state(controller)).toMatchObject({ text: TYPED, draft: null, save: { kind: 'conflict', theirs: { text: THEIRS } } });
        expect(computer.readText(FILE)).toBe(THEIRS);
    });

    it('gives way to what the file says by then when the user does not want it', async () => {
        await leaveUnfinished();
        computer.setFile(FILE, THEIRS);
        const controller = await open();
        controller.closeText();
        await idle();
        expect(state(controller)).toMatchObject({ text: THEIRS, earlier: MAP, draft: null });
    });

    /** The same with an edit under it that could not be saved. */
    async function leaveBoth() {
        const controller = await open();
        computer.beforeNext(RPC_METHODS.WRITE_FILE, () => ({ success: false, error: 'not answering' }));
        controller.setKind(item(controller, '乙').id, 'todo');
        const edited = state(controller).text;
        await controller.openText(); // the save before it fails
        const text = edited.replace('- [ ] 乙\n', '- 丙\n');
        controller.typeText(text);
        computer.beforeNext(RPC_METHODS.WRITE_FILE, () => ({ success: false, error: 'not answering' }));
        await controller.settleAndSave();
        return { edited, text };
    }

    it('stays beside an edit that is not in the file yet', async () => {
        const { edited, text } = await leaveBoth();
        const later = await open();
        expect(state(later)).toMatchObject({ text: edited, draft: text });
        await idle();
        expect(computer.readText(FILE)).toBe(edited);
        later.applyText();
        expect(await saved(later)).toBe(true);
        expect(computer.readText(FILE)).toBe(text);
    });

    it('can still be read when the file is gone', async () => {
        await leaveUnfinished();
        computer.removeFile(FILE);
        const controller = await open();
        for (const page of [controller, await open()]) {
            expect(state(page)).toMatchObject({ phase: 'nothing', draft: null });
            expect(state(page).earlier).toContain(TYPED);
            // and so can the map itself, of which the text may have left something out
            expect(state(page).earlier!.split('# A\n')).toHaveLength(3);
        }
    });

    it('can still be read when the file is gone, and so can the edit beside it that was not saved', async () => {
        const { edited, text } = await leaveBoth();
        computer.removeFile(FILE);
        for (const page of [await open(), await open()]) {
            expect(state(page)).toMatchObject({ phase: 'nothing', draft: null });
            expect(state(page).earlier).toContain(text);
            expect(state(page).earlier).toContain(edited);
        }
    });
});

describe('a map that is open on two pages of this device', () => {
    const TYPED = `${MAP}- 丙\n`;
    /** The first page is left behind with a text that is not applied; the second one goes on with it. */
    async function twoPages() {
        const first = await open();
        await first.openText();
        first.typeText(TYPED);
        await first.settleAndSave();
        const second = await open();
        expect(state(second).draft).toBe(TYPED);
        return { first, second };
    }

    it('keeps the text the second page went on with, whatever becomes of the first one', async () => {
        const { first, second } = await twoPages();
        second.typeText(`${TYPED}- 丁\n`);
        await second.settleAndSave();
        await first.settleAndSave(); // the agent beside it ended a turn, or the page is closed
        expect(state(await open()).draft).toBe(`${TYPED}- 丁\n`);

        await first.reread(); // it is looked at again
        expect(state(first)).toMatchObject({ text: MAP, draft: `${TYPED}- 丁\n` });
    });

    it('goes on from what the second page saved when the first one is looked at again', async () => {
        const { first, second } = await twoPages();
        second.applyText();
        await saved(second);
        await first.settleAndSave();
        expect(state(await open())).toMatchObject({ text: TYPED, draft: null });
        await first.reread();
        expect(state(first)).toMatchObject({ text: TYPED, draft: null, save: { kind: 'idle' }, earlier: null });
        expect(computer.readText(FILE)).toBe(TYPED);
    });

    it('leaves an edit that could not be saved to the page that went on with it', async () => {
        const first = await open();
        computer.beforeNext(RPC_METHODS.WRITE_FILE, () => ({ success: false, error: 'not answering' }));
        first.setKind(item(first, '乙').id, 'todo');
        await saved(first);
        computer.beforeNext(RPC_METHODS.WRITE_FILE, () => ({ success: false, error: 'not answering' }));
        const second = await open();
        await idle();
        computer.beforeNext(RPC_METHODS.WRITE_FILE, () => ({ success: false, error: 'not answering' }));
        second.remove(item(second, '甲').id);
        await idle();
        const newest = state(second).text;
        await first.settleAndSave();
        expect(computer.readText(FILE)).toBe(MAP);
        expect(await saved(second)).toBe(true);
        expect(computer.readText(FILE)).toBe(newest);
        await first.reread();
        expect(state(first)).toMatchObject({ text: newest, earlier: null });
    });

    it('has one text on both: what was typed last, whichever page that was on', async () => {
        const { first, second } = await twoPages();
        first.typeText(`${TYPED}- 戊\n`);
        await second.reread(); // the user comes to the other window
        expect(state(second).draft).toBe(`${TYPED}- 戊\n`);
        second.typeText(`${TYPED}- 戊\n- 己\n`);
        await first.settleAndSave(); // it is covered, with nothing typed on it since
        await first.reread();
        expect(state(first).draft).toBe(`${TYPED}- 戊\n- 己\n`);
        expect(state(await open()).draft).toBe(`${TYPED}- 戊\n- 己\n`);

        first.closeText(); // given up there, and with that everywhere
        await idle();
        await second.reread();
        expect(state(second)).toMatchObject({ text: MAP, draft: null, earlier: null });
    });

    it('keeps what was typed on one page to read when the other is changed before it could show that', async () => {
        const first = await open();
        const second = await open();
        let answer: (value: unknown) => void = () => {};
        computer.beforeNext(RPC_METHODS.WRITE_FILE, () => new Promise((resolve) => { answer = resolve; }));
        second.setKind(item(second, '乙').id, 'todo'); // this save has no answer yet
        await first.reread(); // the user goes to the first page
        await first.openText();
        first.typeText(TYPED);
        await second.reread(); // and comes back while the second one still waits
        second.setKind(item(second, '甲').id, 'todo');
        const newest = state(second).text;
        answer({ success: false, error: 'not answering' });
        await idle();
        await first.reread();
        for (const page of [first, second, await open()]) {
            expect(state(page)).toMatchObject({ text: newest, draft: null });
            expect(state(page).earlier).toContain(TYPED);
        }
    });

    it.each(['first', 'second'] as const)('leaves away what the user put away on the %s one', async (where) => {
        const first = await open();
        computer.setFile(FILE, THEIRS);
        first.setKind(item(first, '乙').id, 'todo');
        await saved(first);
        first.takeTheirs(); // what the user wrote can still be read, on both pages
        const second = await open();
        expect(state(second).earlier).toContain('- [ ] 乙');
        let answer: (value: unknown) => void = () => {};
        computer.beforeNext(RPC_METHODS.WRITE_FILE, () => new Promise((resolve) => { answer = resolve; }));
        second.setKind(item(second, '乙').id, 'todo'); // this save has no answer yet
        await first.reread(); // the user goes to the first page
        if (where === 'first') first.putEarlierAway();
        await second.reread(); // and comes back while the second one still waits
        if (where === 'second') second.putEarlierAway();
        else second.setKind(item(second, '甲').id, 'todo');
        expect(state(second).earlier).toBeNull();
        answer({ success: false, error: 'not answering' });
        await idle();
        expect(state(await open()).earlier).toBeNull();
    });

    it('takes nothing away on a device that has no room to keep a copy', async () => {
        const first = await open();
        const storage = getPersistenceStorage();
        const full = vi.spyOn(storage, 'set').mockImplementation(() => { throw new Error('no room'); });
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            computer.beforeNext(RPC_METHODS.WRITE_FILE, () => ({ success: false, error: 'not answering' }));
            first.setKind(item(first, '乙').id, 'todo');
            await saved(first);
            const mine = state(first).text;
            await first.openText();
            first.typeText(TYPED);
            await first.reread();
            await first.settleAndSave();
            await first.reread();
            expect(state(first)).toMatchObject({ text: mine, draft: TYPED });
        } finally {
            full.mockRestore();
            log.mockRestore();
        }
    });
});

describe('an edit that did not get into the file', () => {
    it('stays on the page, can be saved again, and is still there after the page was closed', async () => {
        const controller = await open();
        computer.beforeNext(RPC_METHODS.WRITE_FILE, () => { throw new Error('machine offline'); });
        controller.setKind(item(controller, '乙').id, 'todo');
        expect(await saved(controller)).toBe(false);
        expect(state(controller).save).toEqual({ kind: 'failed', message: 'machine offline' });
        expect(item(controller, '乙').kind).toBe('todo');

        const later = await open();
        expect(item(later, '乙').kind).toBe('todo');
        expect(await saved(later)).toBe(true);
        expect(computer.readText(FILE)).toContain('- [ ] 乙');
        expect(state(await open())).toMatchObject({ earlier: null, save: { kind: 'idle' } });
    });

    it('is a conflict when the file was changed while the page was closed', async () => {
        const controller = await open();
        computer.beforeNext(RPC_METHODS.WRITE_FILE, () => ({ success: false, error: 'not answering' }));
        controller.setKind(item(controller, '乙').id, 'todo');
        await saved(controller);
        computer.setFile(FILE, '# A\n\n- 丙\n');
        const later = await open();
        expect(item(later, '乙').kind).toBe('todo');
        expect(state(later).save).toMatchObject({ kind: 'conflict', theirs: { text: '# A\n\n- 丙\n' } });
        expect(computer.readText(FILE)).toBe('# A\n\n- 丙\n');
    });

    it('stays a conflict however often the page is closed, until the user has chosen', async () => {
        const controller = await open();
        computer.beforeNext(RPC_METHODS.WRITE_FILE, () => ({ success: false, error: 'not answering' }));
        controller.setKind(item(controller, '乙').id, 'todo');
        await saved(controller);
        const theirs = '# A\n\n- 丙\n';
        computer.setFile(FILE, theirs);
        const later = await open();
        later.setKind(item(later, '甲').id, 'todo'); // more is changed before anything was chosen
        expect(await saved(later)).toBe(false);

        const last = await open();
        expect(await saved(last)).toBe(false);
        expect(computer.readText(FILE)).toBe(theirs);
        expect(state(last).save).toMatchObject({ kind: 'conflict', theirs: { text: theirs } });
        expect([item(last, '甲').kind, item(last, '乙').kind]).toEqual(['todo', 'todo']);
        await last.keepMine();
        expect(state(last)).toMatchObject({ save: { kind: 'saved' }, earlier: theirs });
    });

    it('is written whole once the user says so when only its beginning is in the file, also after the page was closed', async () => {
        const beginning = '# A\n\n- 甲：管甲\n';
        // Cut between two characters, and in the middle of one.
        for (const there of [Buffer.from(beginning), Buffer.concat([Buffer.from(beginning), Buffer.from('  - [ ] 甲').subarray(0, -1)])]) {
            getPersistenceStorage().clearAll();
            use({ files: { [FILE]: MAP } });
            const controller = await open();
            computer.beforeNext(RPC_METHODS.READ_FILE, () => computer.setFile(FILE, there));
            controller.setKind(item(controller, '乙').id, 'todo');
            expect(await saved(controller)).toBe(false);
            expect(state(controller).save.kind).toBe('conflict');

            const later = await open();
            // Somebody who took the end away leaves the same: nothing is put back without being asked.
            expect(await saved(later)).toBe(false);
            expect(computer.writes()).toHaveLength(1);
            const { save } = state(later);
            expect(save.kind).toBe('conflict');
            await later.keepMine();
            expect(state(later)).toMatchObject({ save: { kind: 'saved' }, earlier: save.kind === 'conflict' ? save.theirs?.text : null });
            expect(computer.readText(FILE)).toBe('# A\n\n- 甲：管甲\n  - [ ] 甲一\n- [ ] 乙\n');
        }
    });

    it('can still be read after the user took a file that ends in the middle of a character', async () => {
        const controller = await open();
        const cut = Buffer.from('# A\n\n- 甲：管甲').subarray(0, -1);
        computer.beforeNext(RPC_METHODS.READ_FILE, () => computer.setFile(FILE, cut));
        controller.setKind(item(controller, '乙').id, 'todo');
        expect(await saved(controller)).toBe(false);
        const mine = state(controller).text;
        controller.takeTheirs();
        await controller.reread(); // the same file as before
        expect(state(controller)).toMatchObject({ phase: 'ready', text: '# A\n\n- 甲：管', earlier: mine });
        expect(state(await open())).toMatchObject({ phase: 'ready', text: '# A\n\n- 甲：管', earlier: mine });
    });

    it('is asked about when its save got there only in part, although it was undone meanwhile', async () => {
        const controller = await open();
        computer.beforeNext(RPC_METHODS.READ_FILE, () => computer.setFile(FILE, '# A\n\n- 甲'));
        controller.setKind(item(controller, '乙').id, 'todo');
        controller.undo();
        expect(await saved(controller)).toBe(false);
        expect(state(controller)).toMatchObject({ text: MAP, save: { kind: 'conflict' } });
        await controller.keepMine();
        expect(computer.readText(FILE)).toBe(MAP);
    });

    it('is still there after an answer that came late to a page that was closed', async () => {
        const closed = await open();
        const answer = lateAnswer();
        closed.setKind(item(closed, '乙').id, 'todo');
        await idle();
        const written = computer.readText(FILE)!;
        void closed.settleAndSave();

        const page = await open();
        computer.beforeNext(RPC_METHODS.WRITE_FILE, () => ({ success: false, error: 'not answering' }));
        page.setKind(item(page, '甲').id, 'todo');
        await idle();
        expect(state(page).save.kind).toBe('failed');
        answer(written);
        await idle();

        const later = await open();
        expect(await saved(later)).toBe(true);
        expect([item(later, '甲').kind, item(later, '乙').kind]).toEqual(['todo', 'todo']);
        expect(computer.readText(FILE)).toBe(state(later).text);
    });

    it('can still be read after such an answer when the user took the other version', async () => {
        const closed = await open();
        const answer = lateAnswer();
        void closed.reread(); // finds THEIRS
        computer.setFile(FILE, THEIRS);
        await idle();

        const page = await open();
        computer.setFile(FILE, `${THEIRS}- 丙\n`);
        page.setKind(item(page, '乙').id, 'todo');
        expect(await saved(page)).toBe(false);
        const mine = state(page).text;
        page.takeTheirs();
        answer(THEIRS);
        await idle();
        const later = await open();
        expect(state(later).text).toBe(`${THEIRS}- 丙\n`);
        expect(state(later).earlier!.startsWith(mine)).toBe(true); // before what was replaced earlier
    });

    it('is not saved unasked once it met another version, even when the file says again what it was made on', async () => {
        const controller = await open();
        computer.beforeNext(RPC_METHODS.READ_FILE, () => computer.setFile(FILE, MAP)); // taken out again right after it was written
        controller.setKind(item(controller, '乙').id, 'todo');
        expect(await saved(controller)).toBe(false);
        const later = await open();
        expect(await saved(later)).toBe(false);
        expect(state(later).save).toMatchObject({ kind: 'conflict', theirs: { text: MAP } });
        expect(computer.writes()).toHaveLength(1);
    });

    it('starts nothing when it was undone while its save, which then failed, was on its way', async () => {
        const controller = await open();
        controller.setKind(item(controller, '乙').id, 'todo');
        computer.setFile(FILE, THEIRS);
        noAnswer();
        controller.undo();
        expect(await saved(controller)).toBe(false);
        expect(state(controller).text).toBe(MAP);
        expect(await saved(controller)).toBe(false); // now it could be looked at, and is another one
        expect(state(controller)).toMatchObject({ text: THEIRS, earlier: MAP });
        expect(await saved(controller)).toBe(true);
    });

    it('has nothing left to say once it was undone: the page shows what the file says by then', async () => {
        for (const now of [MAP, THEIRS]) {
            getPersistenceStorage().clearAll();
            use({ files: { [FILE]: MAP } });
            const controller = await open();
            computer.beforeNext(RPC_METHODS.WRITE_FILE, () => ({ success: false, error: 'not answering' }));
            controller.setKind(item(controller, '乙').id, 'todo');
            await saved(controller);
            computer.setFile(FILE, now);
            controller.undo();
            await idle();
            expect(state(controller)).toMatchObject({ text: now, save: { kind: 'idle' }, earlier: now === MAP ? null : MAP });
            expect(await saved(controller)).toBe(true);
        }
    });

    it('gets into the file also when this device has no room to keep a copy', async () => {
        const full = vi.spyOn(getPersistenceStorage(), 'set').mockImplementation(() => { throw new Error('QuotaExceededError'); });
        const complaint = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            const controller = await open();
            expect(state(controller).phase).toBe('ready');
            controller.setKind(item(controller, '乙').id, 'todo');
            expect(await saved(controller)).toBe(true);
            expect(computer.readText(FILE)).toContain('- [ ] 乙');
            expect(complaint).toHaveBeenCalled();
        } finally {
            full.mockRestore();
            complaint.mockRestore();
        }
    });

    it('is never put back into a project folder that was deleted', async () => {
        const controller = await open();
        computer.removeFolder('/w/app');
        controller.setKind(item(controller, '乙').id, 'todo');
        expect(await saved(controller)).toBe(false);
        expect(state(controller).save).toEqual({ kind: 'conflict', theirs: null });
        await controller.keepMine();
        expect(state(controller).save).toEqual({ kind: 'folderGone' });
        expect(computer.hasFolder('/w/app')).toBe(false);
    });
});

describe('a map that is compared with its project', () => {
    const { DAEMON_PROJECT_MAP_UPDATE_GET: LOOK, WRITE_FILE: WRITE } = RPC_METHODS;
    /** What the map should say since the project changed: one item is somewhere else, one is new, one is gone. */
    const MAP = '# A\n\n- 甲 `src/a`：管甲\n  - [ ] 甲一\n- 乙 `src/b`：管乙\n- 丙 `src/c`：管丙\n';
    const SHOULD = '# A\n\n- 甲 `lib/a`：管甲\n  - [ ] 甲一\n- 丙 `src/c`：管丙\n- 丁 `src/d`：管丁\n';
    const MOVED = MAP.replace('`src/a`', '`lib/a`');

    beforeEach(() => {
        use({ files: { [FILE]: MAP } });
        computer.updates.answer = SHOULD;
    });
    /** Nothing is on its way, unsaved, to be chosen or left on the device: the page and the file say the same. */
    const isSettled = async (controller: Controller, text: string) => {
        await idle();
        expect(computer.readText(FILE)).toBe(text);
        expect(state(controller).text).toBe(text);
        expect(state(controller).save.kind).toMatch(/idle|saved/);
        await controller.close();
        const again = createProjectMapController(target);
        await again.open();
        await idle();
        expect(state(again)).toMatchObject({ text, save: { kind: 'idle' }, draft: null });
        expect(computer.readText(FILE)).toBe(text);
    };

    it('is changed where it does not fit any more, marked there, and back again with one undo', async () => {
        const controller = await open();
        const looking = controller.update();
        expect(state(controller).fit).toEqual({ kind: 'looking' });
        await looking;
        expect(computer.updates.asked).toEqual([MAP]);
        expect(computer.readText(FILE)).toBe(SHOULD);
        expect(state(controller)).toMatchObject({ text: SHOULD, fit: { kind: 'right' }, save: { kind: 'idle' }, canUndo: true, canRedo: false });
        expect(state(controller).updated).toEqual({ ids: new Set([item(controller, '甲').id, item(controller, '丁').id]), count: 3 });
        expect(computer.updates.taken).toHaveLength(1);
        expect(readProjectMapDeviceRecord(target)).toMatchObject({ seen: { text: SHOULD }, unsaved: null });

        controller.undo();
        await saved(controller);
        expect(state(controller)).toMatchObject({ text: MAP, updated: null, canUndo: false });
        await controller.update();
        expect(computer.updates.asked).toEqual([MAP, MAP]); // the project's computer says now that it is right
        expect(state(controller)).toMatchObject({ fit: { kind: 'right' }, save: { kind: 'idle' } }); // the last thing there is to say
        await isSettled(controller, MAP);
    });

    it('is not marked any more once another version came in', async () => {
        const controller = await open();
        await controller.update();
        computer.setFile(FILE, MOVED);
        await controller.reread();
        expect(state(controller)).toMatchObject({ text: MOVED, updated: null });
    });

    it('stays as it is while it fits, or while that cannot be told', async () => {
        const controller = await open();
        computer.updates.answer = null;
        await controller.update();
        expect(state(controller)).toMatchObject({ fit: { kind: 'right' }, updated: null });
        computer.updates.answer = { errorCode: 'usage_limit' };
        await controller.update();
        expect(state(controller).fit).toEqual({ kind: 'failed', errorCode: 'usage_limit' });
        computer.maps.computer = 'old';
        await controller.update();
        expect(state(controller).fit).toEqual({ kind: 'failed', errorCode: 'notTaken' });
        computer.maps.computer = 'away';
        await controller.update();
        expect(state(controller).fit).toEqual({ kind: 'failed', errorCode: 'unanswered' });
        expect(computer.writes()).toEqual([]);
        await isSettled(controller, MAP);
    });

    it('offers nothing to look back for: what the update did is marked and can be undone', async () => {
        const controller = await open();
        await controller.update();
        expect(state(controller)).toMatchObject({ text: SHOULD, canUndo: true, earlier: null });
        await controller.close();
        expect(state(await open()).earlier).toBeNull();
    });

    it('goes on offering the version before a change from elsewhere, until the map says all of it again', async () => {
        const controller = await open();
        const others = MAP.replace('- 丙 `src/c`：管丙\n', '');
        computer.setFile(FILE, others);
        await controller.reread();
        computer.updates.answer = others.replace('`src/a`', '`lib/a`');
        await controller.update();
        expect(state(controller).earlier).toBe(MAP);
        computer.updates.answer = MOVED;
        await controller.update();
        expect(state(controller).earlier).toBeNull();
    });

    it('is compared as its file says it by now', async () => {
        const controller = await open();
        computer.setFile(FILE, MOVED);
        await controller.update();
        expect(computer.updates.asked).toEqual([MOVED]);
        await isSettled(controller, SHOULD);
    });

    it('is looked at once more when that was asked for while it was under way', async () => {
        const controller = await open();
        computer.updates.answer = null;
        computer.beforeNext(LOOK, () => { void controller.update(); void controller.update(); });
        await controller.update();
        expect(computer.updates.asked).toHaveLength(2);
        expect(state(controller).fit).toEqual({ kind: 'right' });
    });

    it('is not compared while its text is open, something is typed, or the user has to choose', async () => {
        const controller = await open();
        await controller.openText();
        await controller.update();
        controller.closeText();
        controller.type(item(controller, '甲').id, 'desc', '管');
        await controller.update();
        expect(computer.updates.asked).toEqual([]);

        computer.setFile(FILE, MOVED);
        await controller.settleAndSave();
        expect(state(controller).save.kind).toBe('conflict');
        await controller.update();
        expect(computer.updates.asked).toEqual([]);
        expect(state(controller).fit).toEqual({ kind: 'unknown' });
    });

    it('is not compared while its file cannot be read', async () => {
        const controller = await open();
        noAnswer();
        await controller.update();
        expect(computer.updates.asked).toEqual([]);
        expect(state(controller).rereadFailure).not.toBeNull();
        await controller.update();
        await isSettled(controller, SHOULD);
    });

    it('keeps what the user changes while it is compared, and says nothing of the update', async () => {
        const controller = await open();
        const kinds = ['done', 'todo'] as const;
        // Before the answer is there, and while the update is being written.
        for (const [at, method] of [LOOK, WRITE].entries()) {
            const mine = MAP.replace('- 乙', at === 0 ? '- [x] 乙' : '- [ ] 乙');
            computer.updates.answer = SHOULD;
            computer.beforeNext(method, () => { controller.setKind(item(controller, '乙').id, kinds[at]!); });
            await controller.update();
            await saved(controller);
            expect(state(controller), method).toMatchObject({ text: mine, updated: null, fit: { kind: 'unknown' } });
            expect(computer.readText(FILE), method).toBe(mine);
            // The update is not even written once something was changed.
            expect(computer.writes(), method).toHaveLength(at === 0 ? 1 : 3);
        }
        expect(computer.updates.taken).toEqual([]);
        controller.undo();
        controller.undo();
        await saved(controller);
        await isSettled(controller, MAP);
    });

    it('is as it was when the user was typing while it was written, and gave that up', async () => {
        const controller = await open();
        computer.beforeNext(WRITE, () => { controller.startNaming(item(controller, '乙').id); controller.typeName('不要'); });
        await controller.update();
        controller.finishNaming(false);
        expect(state(controller).updated).toBeNull();
        expect(computer.updates.taken).toEqual([]);
        await isSettled(controller, MAP);
    });

    it('takes in what somebody else has written meanwhile, before or right after the update', async () => {
        const theirs = MAP.replace('管乙', '他们改的');
        for (const written of [
            () => { computer.beforeNext(WRITE, () => computer.setFile(FILE, theirs)); },
            // The write got there, and right after it theirs did.
            () => { computer.beforeNext(WRITE, () => { computer.setFile(FILE, theirs); return { success: true, hash: 'of the update' }; }); },
        ]) {
            use({ files: { [FILE]: MAP } });
            getPersistenceStorage().clearAll();
            computer.updates.answer = SHOULD;
            const controller = await open();
            written();
            await controller.update();
            expect(state(controller)).toMatchObject({ updated: null });
            expect(computer.updates.taken).toEqual([]);
            await isSettled(controller, theirs);
        }
    });

    it('is as it was when the update could not be written, and says so', async () => {
        const controller = await open();
        computer.beforeNext(WRITE, () => ({ success: false, error: 'disk full' }));
        await controller.update();
        expect(state(controller)).toMatchObject({ text: MAP, updated: null, fit: { kind: 'failed', errorCode: 'write_failed' } });
        expect(computer.updates.taken).toEqual([]);
        await isSettled(controller, MAP);
    });

    it('is shown as the file says it when the update got there and only the answer was lost', async () => {
        const controller = await open();
        computer.beforeNext(WRITE, () => { computer.setFile(FILE, SHOULD); return { success: false, error: 'timeout' }; });
        await controller.update();
        await isSettled(controller, SHOULD);
    });

    it('is whole again once the user says so when only the beginning of the update got there', async () => {
        const controller = await open();
        const beginning = SHOULD.slice(0, 20);
        computer.beforeNext(WRITE, () => { computer.setFile(FILE, beginning); return { success: true, hash: 'of all of it' }; });
        await controller.update();
        expect(state(controller)).toMatchObject({ text: MAP, updated: null, save: { kind: 'conflict', theirs: { text: beginning } } });
        expect(computer.updates.taken).toEqual([]);
        expect(computer.writes()).toHaveLength(1); // nothing more without the user
        await controller.keepMine();
        await isSettled(controller, MAP);
    });

    it('is not put back when its file was deleted right after the update', async () => {
        const controller = await open();
        computer.beforeNext(WRITE, () => { computer.removeFile(FILE); return { success: true, hash: 'of the update' }; });
        await controller.update();
        await idle();
        expect(state(controller)).toMatchObject({ phase: 'nothing', updated: null, earlier: MAP });
        expect(computer.readText(FILE)).toBeNull();
    });

    it('is not compared with the project any more once the page is closed', async () => {
        const controller = await open();
        computer.beforeNext(RPC_METHODS.READ_FILE, () => { void controller.close(); });
        await controller.update();
        expect(computer.updates.asked).toEqual([]);
    });

    it('is not changed any more once the page is closed', async () => {
        const controller = await open();
        computer.beforeNext(LOOK, () => { void controller.close(); });
        await controller.update();
        expect(computer.writes()).toEqual([]);
        await controller.update();
        expect(computer.updates.asked).toHaveLength(1);
        await isSettled(controller, MAP);
    });
});
