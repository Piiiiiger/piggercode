import { createStore, type StoreApi } from 'zustand/vanilla';

import {
    findProjectMapItem,
    insertProjectMapItem,
    projectMapChanges,
    projectMapTrail,
    removeProjectMapItem,
    updateProjectMapItem,
} from '@/sync/domains/projectMap/projectMapEdits';
import { askForProjectMapUpdate, reportProjectMapUpdateTaken } from '@/sync/ops/projectMap';
import {
    PROJECT_MAP_GENERATION_ERROR_CODES,
    asProjectMapFileSays,
    createProjectMapItem,
    keepProjectMapIds,
    parseProjectMap,
    projectMapCanBeEdited,
    projectMapStillSays,
    serializeProjectMap,
    type ProjectMapDoc,
    type ProjectMapItemKind,
} from '@piggercode/protocol';

import {
    isSameProjectMapDeviceRecord,
    readProjectMapDeviceRecord,
    writeProjectMapDeviceRecord,
    type ProjectMapDeviceRecord,
    type ProjectMapEarlierVersion,
} from './file/projectMapDeviceRecord';
import {
    readProjectMapFile,
    writeProjectMapFile,
    type ProjectMapTarget,
    type ProjectMapThere,
    type ProjectMapVersion,
} from './file/projectMapFileAccess';

export type ProjectMapSave =
    /** `folderGone`: the project's folder was deleted. */
    | Readonly<{ kind: 'idle' | 'saving' | 'saved' | 'folderGone' }>
    | Readonly<{ kind: 'failed'; message: string }>
    /** The file is not what the edit here was made on, or is gone (`theirs` null): the user chooses which one stays. */
    | Readonly<{ kind: 'conflict'; theirs: ProjectMapVersion | null }>;

/** Whether the map still fits its project. `right`: it did when that was looked at last. */
export type ProjectMapFit =
    | Readonly<{ kind: 'unknown' | 'looking' | 'right' }>
    /** One of `PROJECT_MAP_GENERATION_ERROR_CODES` or a `ProjectMapNoAnswer`. */
    | Readonly<{ kind: 'failed'; errorCode: string }>;

export type ProjectMapState = Readonly<{
    /** `nothing`: the computer looked and there is no map. `notText`: something else is in its place. */
    phase: 'loading' | 'nothing' | 'notText' | 'failed' | 'ready';
    failure: string | null;
    doc: ProjectMapDoc;
    /** What the file should say: its own text until something is changed here. */
    text: string;
    /** False when the map would not read back the same; then only the text can be changed. */
    editable: boolean;
    save: ProjectMapSave;
    /** The map's text while the user changes it as a whole; the map takes it in when it is applied. Null while its text is not open. */
    draft: string | null;
    /** What is not in the file any more: the version before a change made elsewhere that left something out, and what the user wrote and gave up or lost. Until it is put away. */
    earlier: string | null;
    /** Why the file could not be read again; the map keeps showing what was read last. */
    rereadFailure: string | null;
    fit: ProjectMapFit;
    /** What the last update changed, until it is undone or another version is shown. */
    updated: Readonly<{ ids: ReadonlySet<string>; count: number }> | null;
    selectedId: string | null;
    /** The item whose name is being typed on its card. */
    namingId: string | null;
    foldedIds: ReadonlySet<string>;
    canUndo: boolean;
    canRedo: boolean;
}>;

/** What undo goes back to. */
type Moment = Pick<ProjectMapState, 'doc' | 'text' | 'editable' | 'selectedId'>;

const EMPTY: ProjectMapDoc = parseProjectMap('');

const INITIAL: ProjectMapState = {
    phase: 'loading',
    failure: null,
    doc: EMPTY,
    text: '',
    editable: false,
    save: { kind: 'idle' },
    draft: null,
    earlier: null,
    rereadFailure: null,
    fit: { kind: 'unknown' },
    updated: null,
    selectedId: null,
    namingId: null,
    foldedIds: new Set(),
    canUndo: false,
    canRedo: false,
};

const UNKNOWN: ProjectMapFit = { kind: 'unknown' };
const RIGHT: ProjectMapFit = { kind: 'right' };

const oneLine = (text: string) => text.replace(/\s*\n\s*/g, ' ').trim();

export type ProjectMapTextField = 'name' | 'desc' | 'path' | 'note';

/** What was typed, the way an item can hold it. */
const tidy: Readonly<Record<ProjectMapTextField, (typed: string) => string>> = {
    name: oneLine,
    desc: oneLine,
    path: (typed) => oneLine(typed.replace(/`/g, '')),
    note: (typed) => typed.replace(/^\n+|\s+$/g, ''),
};

const BETWEEN_VERSIONS = `\n${'─'.repeat(24)}\n\n`;

/** What the user wrote that is in no file. */
const ownTexts = ({ unsaved, draft, earlier }: ProjectMapDeviceRecord): readonly string[] => (
    [unsaved, draft, ...earlier.map((version) => (version.isOwn ? version.text : null))].filter((text) => text !== null)
);

/** The controller of one open project map: the only thing that changes it, and that reads and writes its file. */
export type ProjectMapController = Readonly<{
    target: ProjectMapTarget;
    store: StoreApi<ProjectMapState>;
    /** Reads the file and shows it. Also the way to try again after a failure. */
    open: () => Promise<void>;
    /** The page is gone: finishes and saves what is being typed, and brings in no update any more. */
    close: () => Promise<void>;
    /** Reads the file again, because it may be another one by now. While something is changed or saved here, that waits until it is over. */
    reread: () => Promise<void>;
    /**
     * Has the project's computer look whether the map still fits the project, and changes it where it does not. That is
     * one step to undo; what the user does here meanwhile goes first, and the update waits for the next look.
     */
    update: () => Promise<void>;
    select: (id: string | null) => void;
    toggleFold: (id: string) => void;
    /**
     * Changes an item while it is typed: the map follows at once, the file when `settleAndSave` is called.
     * Returns what was typed the way the map holds it.
     */
    type: (id: string, field: ProjectMapTextField, typed: string) => string;
    setKind: (id: string, kind: ProjectMapItemKind) => void;
    startNaming: (id: string) => void;
    /** Changes the name while it is typed on a card. */
    typeName: (name: string) => void;
    /** Ends typing a name on a card. A new item without a name is not added. */
    finishNaming: (keep: boolean) => void;
    addInside: (id: string) => void;
    addBelow: (id: string) => void;
    remove: (id: string) => void;
    undo: () => void;
    redo: () => void;
    /** Saves the map and opens its text (`draft`), to be changed as a whole. Until that ends, no other version comes in under it. */
    openText: () => Promise<void>;
    typeText: (text: string) => void;
    /** Ends that without a change. */
    closeText: () => void;
    /** Ends that: the map becomes what the text says. */
    applyText: () => void;
    /** Finishes what is being typed, and saves it. A text that is open stays open, also after the page was closed. */
    settleAndSave: () => Promise<void>;
    /**
     * Before something is done with the map: saves it or, with nothing to save, looks at the file again. True when the
     * file says what the map says, and no other version came in for it.
     */
    makeSure: () => Promise<boolean>;
    takeTheirs: () => void;
    keepMine: () => Promise<void>;
    putEarlierAway: () => void;
}>;

export function createProjectMapController(target: ProjectMapTarget): ProjectMapController {
    const store = createStore<ProjectMapState>(() => INITIAL);
    const { getState: get, setState: set } = store;

    /** The file as this page last read or wrote it; null when there is none that its text may be written over. */
    let base: ProjectMapVersion | null = null;
    /** The map before the change that is still being typed. */
    let before: Moment | null = null;
    /** The file was to be read again while that could not be done. */
    let owesReread = false;
    /** What the page offers as `earlier`, see the device's record. */
    let earlier: readonly ProjectMapEarlierVersion[] = [];
    const past: Moment[] = [];
    const future: Moment[] = [];
    let saving: Promise<boolean> | null = null;
    let isOpen = false;
    let isUpdating = false;
    /** Another look was asked for while one was under way: the project may have changed since that began. */
    let owesUpdate = false;

    const moment = (): Moment => {
        const { doc, text, editable, selectedId } = get();
        return { doc, text, editable, selectedId };
    };
    const canEdit = () => get().phase === 'ready' && get().editable;
    const isUnsaved = () => get().phase === 'ready' && get().text !== base?.text;
    const onMap = (doc: ProjectMapDoc, id: string | null) => (id !== null && findProjectMapItem(doc.root, id) ? id : null);

    /** What this page last read from the device, or left on it. */
    let kept = readProjectMapDeviceRecord(target);

    const asRecord = (): ProjectMapDeviceRecord => {
        const { text, draft, save: saved } = get();
        const unsaved = isUnsaved() ? text : null;
        // Once there was a choice to make, it is asked again after the page was closed, whatever the file says by then.
        const seen = unsaved !== null && saved.kind === 'conflict' ? null : base;
        return { seen, earlier, unsaved, draft: draft === text ? null : draft };
    };

    const remember = () => {
        const there = readProjectMapDeviceRecord(target);
        if (!isSameProjectMapDeviceRecord(there, kept)) {
            // Another page went on with the map, and this one could not show it yet: what the user wrote there can still be
            // read. A version both pages knew stays only while neither of them has put it away.
            const isIn = (versions: readonly ProjectMapEarlierVersion[], text: string) => versions.some((version) => version.text === text);
            const known = kept.earlier;
            offerEarlier(earlier.filter(({ text }) => !isIn(known, text) || isIn(there.earlier, text)));
            const mine = ownTexts(asRecord());
            for (const text of ownTexts({ ...there, earlier: there.earlier.filter((version) => !isIn(known, version.text)) })) {
                if (!mine.includes(text)) setAside(text, true);
            }
        }
        writeProjectMapDeviceRecord(target, asRecord());
        kept = readProjectMapDeviceRecord(target); // the device may have no room for it
    };

    /** The same after an answer. That can come late, to a page that was closed: what a page opened since left on the device stays. */
    const rememberAnswer = () => {
        if (isSameProjectMapDeviceRecord(readProjectMapDeviceRecord(target), kept)) remember();
    };

    /**
     * Whether another page on this device went on with the map after this one had left there all the user wrote here.
     * From then on this page writes nothing, and it goes on from what that one left when it is looked at again.
     */
    const isLeftBehind = () => {
        const left = ownTexts(kept);
        return !before && ownTexts(asRecord()).every((text) => left.includes(text))
            && !isSameProjectMapDeviceRecord(readProjectMapDeviceRecord(target), kept);
    };

    const offerEarlier = (versions: readonly ProjectMapEarlierVersion[]) => {
        earlier = versions;
        set({ earlier: versions.length > 0 ? versions.map((version) => version.text).join(BETWEEN_VERSIONS) : null });
    };

    /** Of the versions that came from elsewhere only the last one stays; what the user wrote stays until they put it away. */
    const setAside = (text: string, isOwn: boolean) => {
        const wasOwn = earlier.some((version) => version.isOwn && version.text === text);
        offerEarlier([
            { text, isOwn: isOwn || wasOwn },
            ...earlier.filter((version) => version.text !== text && (version.isOwn || isOwn)),
        ]);
    };

    const readText = (text: string): Pick<ProjectMapState, 'doc' | 'text' | 'editable' | 'selectedId'> => {
        const said = parseProjectMap(text);
        const doc = { root: keepProjectMapIds(get().doc.root, said.root), comments: said.comments };
        return { doc, text, editable: projectMapCanBeEdited(text, doc), selectedId: onMap(doc, get().selectedId) };
    };

    const forgetHistory = () => {
        before = null;
        past.length = 0;
        future.length = 0;
    };

    /** Shows a version of the file, or an edit made on it. What could be undone was undone against another one, so that ends here. */
    const show = (version: ProjectMapVersion | null, text: string) => {
        base = version;
        forgetHistory();
        set({
            ...readText(text),
            phase: 'ready',
            failure: null,
            rereadFailure: null,
            updated: null,
            namingId: null,
            save: { kind: 'idle' },
            canUndo: false,
            canRedo: false,
        });
    };

    /** Whether something a text says is not on the map. One the map cannot hold as it is may say more than can be compared. */
    const isMissed = (text: string) => {
        const said = parseProjectMap(text);
        return text !== get().text && !(projectMapCanBeEdited(text, said) && projectMapStillSays(get().doc, said));
    };

    /** After another version came in for the one that said `text`: that can still be read while something it said is missed. */
    const offerWhatIsMissed = (text: string | null) => {
        offerEarlier(earlier.filter((one) => one.isOwn || isMissed(one.text)));
        if (text !== null && isMissed(text)) setAside(text, false);
    };

    /** Shows a version from elsewhere. */
    const takeIn = (version: ProjectMapVersion) => {
        const { phase, text } = get();
        show(version, version.text);
        offerWhatIsMissed(phase === 'ready' ? text : null);
    };

    const showNoMap = (phase: 'nothing' | 'notText') => {
        base = null;
        forgetHistory();
        set({ ...INITIAL, phase, earlier: get().earlier });
    };

    /* ---- saving ---- */

    /** The file is `write`'s alone until it has ended; then comes what had to wait for that. */
    const whileSaving = (write: () => Promise<boolean>): Promise<boolean> => {
        const written = async () => {
            try {
                return await write();
            } finally {
                saving = null;
                catchUp();
            }
        };
        saving = written();
        return saving;
    };

    /** True when the newest text is in the file; false when it is not, also because the file turned out to be another one. */
    const writeUntilSaved = async (): Promise<boolean> => {
        try {
            while (isUnsaved()) {
                set({ save: { kind: 'saving' } });
                const result = await writeProjectMapFile(target, get().text, base?.hash ?? null);
                if (result.kind === 'written') {
                    base = result.version;
                    rememberAnswer();
                    continue;
                }
                if (result.kind === 'differs') base = null; // the version this page knew was written over
                if (result.kind === 'differs' || result.kind === 'refused') meetOther(result.there);
                else set({ save: result.kind === 'failed' ? { kind: 'failed', message: result.message } : { kind: result.kind } });
                return false;
            }
            set({ save: { kind: 'saved' }, rereadFailure: null });
            return true;
        } catch (error) {
            set({ save: { kind: 'failed', message: error instanceof Error ? error.message : String(error) } });
            return false;
        }
    };

    /** Gets the newest text into the file. After a save that failed, and with nothing to save any more, the file is looked at again. */
    const save = (): Promise<boolean> => {
        if (saving) return saving; // it goes on until the newest text is saved
        const { save: saved } = get();
        if (saved.kind === 'conflict') return Promise.resolve(false);
        if (!isUnsaved()) return saved.kind === 'failed' ? reread() : Promise.resolve(true);
        return whileSaving(writeUntilSaved);
    };

    /** The file is gone, or no map any more. All there was of it here can still be read. */
    const loseMap = (phase: 'nothing' | 'notText') => {
        finishTyping();
        const { text, draft } = get();
        if (get().phase === 'ready') setAside(text, isUnsaved());
        if (draft !== null && draft !== text) setAside(draft, true);
        showNoMap(phase);
        rememberAnswer();
    };

    /** The file is another one than this page knows. With an edit made here, only the user decides from now on which of the two it gets. */
    const meetOther = (there: ProjectMapThere) => {
        if (there.kind !== 'notText' && (before || isUnsaved())) {
            set({ save: { kind: 'conflict', theirs: there.kind === 'file' ? there.version : null }, rereadFailure: null });
            rememberAnswer();
        } else if (there.kind === 'file') {
            takeIn(there.version);
            rememberAnswer();
        } else {
            loseMap(there.kind);
        }
    };

    /* ---- changing ---- */

    const begin = () => {
        before ??= moment();
    };

    /** Ends the change that began: one step to undo, and one save. Nothing at all when the map says the same as before. */
    const settle = () => {
        if (!before) return;
        const was = before;
        before = null;
        const doc = asProjectMapFileSays(get().doc);
        const text = serializeProjectMap(doc);
        if (text === serializeProjectMap(was.doc)) {
            set({ doc: was.doc, text: was.text, namingId: null });
            catchUp();
            return;
        }
        past.push(was);
        future.length = 0;
        set({ doc, text, namingId: null, selectedId: onMap(doc, get().selectedId), canUndo: true, canRedo: false });
        remember();
        void save();
    };

    const finishTyping = () => {
        if (get().namingId !== null) finishNaming(true);
        else settle();
    };

    const change = (next: () => Partial<Pick<ProjectMapState, 'doc' | 'selectedId'>>) => {
        if (!canEdit()) return;
        finishTyping();
        begin();
        set(next());
        settle();
    };

    const withRoot = (root: ProjectMapDoc['root']): Pick<ProjectMapState, 'doc'> => ({ doc: { ...get().doc, root } });

    const startNaming = (id: string) => {
        if (!canEdit()) return;
        finishTyping();
        const place = findProjectMapItem(get().doc.root, id);
        if (!place) return;
        set({ selectedId: id });
        begin();
        set({ namingId: id });
    };

    function finishNaming(keep: boolean) {
        const { namingId, doc } = get();
        if (namingId === null) return;
        if (keep && findProjectMapItem(doc.root, namingId)?.node.name) {
            settle();
            return;
        }
        // Without a name the map is as it was: a new item was never there.
        const was = before;
        before = null;
        set({ namingId: null, ...(was ? { doc: was.doc, selectedId: was.selectedId } : null) });
        catchUp();
    }

    const add = (parentId: string, index: number) => {
        begin();
        const item = createProjectMapItem({ kind: 'todo' });
        const foldedIds = new Set(get().foldedIds);
        foldedIds.delete(parentId);
        set({
            ...withRoot(insertProjectMapItem(get().doc.root, parentId, index, item)),
            selectedId: item.id,
            namingId: item.id,
            foldedIds,
        });
    };

    const travel = (from: Moment[], to: Moment[]) => {
        finishTyping();
        const back = from.pop();
        if (!back) return;
        to.push(moment());
        set({ ...back, updated: null, selectedId: onMap(back.doc, back.selectedId), canUndo: past.length > 0, canRedo: future.length > 0 });
        remember();
        void save();
    };

    /* ---- the file, read ---- */

    /** Shows the map as this device kept it, with all the user has not finished. */
    const showKept = () => {
        kept = readProjectMapDeviceRecord(target);
        const { seen, unsaved, draft } = kept;
        const text = unsaved ?? seen?.text ?? null;
        if (text === null) showNoMap('nothing');
        else show(seen, text);
        set({ draft });
        offerEarlier(kept.earlier);
    };

    const showFirst = (found: ProjectMapThere) => {
        showKept();
        const { seen, unsaved, draft } = kept;
        if (found.kind !== 'file') {
            loseMap(found.kind);
            return;
        }
        const { version } = found;
        if (unsaved !== null && unsaved !== version.text) {
            // It still belongs to the version it was made on: only the user decides to write it over another one.
            if (seen?.hash === version.hash) void save();
            else meetOther(found);
            return;
        }
        // So does a text that is not applied yet. What the file says by now is read when that is closed.
        if (draft !== null && unsaved === null && seen !== null) return;
        takeIn(version);
        remember();
    };

    /** Reads the file, knowing what this page has of it or, before it shows any, what this device kept. */
    const read = () => {
        owesReread = false;
        if (get().phase === 'ready') return readProjectMapFile(target, { text: get().text, version: base });
        const { seen, unsaved } = readProjectMapDeviceRecord(target);
        return readProjectMapFile(target, { text: unsaved ?? '', version: seen });
    };

    const open = async () => {
        isOpen = true;
        set({ phase: 'loading', failure: null });
        const found = await read();
        if (found.kind === 'failed') set({ phase: 'failed', failure: found.message });
        else showFirst(found);
        catchUp();
    };

    const mayReread = () => !before && get().draft === null && !saving && get().phase !== 'loading' && get().save.kind !== 'conflict';

    /** Looks at the file again. True when it says what the map says, and is the one this page knew. */
    const reread = async (): Promise<boolean> => {
        if (!mayReread()) {
            owesReread = true;
            return false;
        }
        const asked = base;
        const { phase, text } = get();
        const found = await read();
        if (!mayReread() || base !== asked || get().text !== text || get().phase !== phase) {
            // Something was changed or saved here meanwhile, so this answer no longer fits.
            owesReread = true;
            catchUp();
            return false;
        }
        if (phase !== 'ready') {
            if (found.kind === 'failed') set({ phase: 'failed', failure: found.message });
            else if (found.kind === 'file' || found.kind !== phase) showFirst(found);
            return false;
        }
        if (found.kind === 'file' && found.version.text === text && found.version.hash !== asked?.hash) {
            base = found.version; // an edit that got there although its save failed
            rememberAnswer();
        }
        // A save that failed has nothing to say any more once its edit is there, or was undone.
        if (get().save.kind === 'failed' && !isUnsaved()) set({ save: { kind: 'idle' } });
        set({ rereadFailure: found.kind === 'failed' ? found.message : null });
        if (found.kind === 'failed') return false;
        if (found.kind === 'file' && found.version.hash === base?.hash) return save(); // an edit that is not there yet
        meetOther(found);
        return false;
    };

    /** For a page that is looked at again. */
    const lookAgain = async () => {
        if (!saving && get().phase !== 'loading' && isLeftBehind()) showKept();
        await reread();
    };

    /** Reads the file again when that was put off, and nothing is in the way any more. */
    function catchUp() {
        if (owesReread && mayReread()) void lookAgain();
    }

    /* ---- the project, compared ---- */

    /** The page is there, the map is what its file says, and nobody is changing it. */
    const isAtRest = () => isOpen && mayReread() && canEdit() && !isUnsaved() && get().rereadFailure === null;

    /**
     * Writes what the map should say instead of `asked`, and shows it once the file says it. It is no edit of the user's: when
     * it does not get there, nothing is left to be saved or asked about, unless the write itself has damaged the file.
     */
    const writeUpdate = async (asked: ProjectMapVersion, text: string): Promise<ProjectMapFit> => {
        const result = await writeProjectMapFile(target, text, asked.hash)
            .catch((error: unknown) => ({ kind: 'failed' as const, message: String(error) }));
        if (result.kind === 'differs' && (result.there.kind !== 'file' || text.startsWith(result.there.version.text))) {
            base = null; // only the beginning got there, over the version this page knew
            meetOther(result.there);
            return UNKNOWN;
        }
        if (result.kind !== 'written') {
            owesReread = true;
            return result.kind === 'failed' ? { kind: 'failed', errorCode: PROJECT_MAP_GENERATION_ERROR_CODES.writeFailed } : UNKNOWN;
        }
        base = result.version;
        if (before || get().text !== asked.text) return UNKNOWN; // changed here meanwhile: that is saved over it
        const was = moment();
        past.push(was);
        future.length = 0;
        const now = readText(text);
        set({ ...now, updated: projectMapChanges(was.doc.root, now.doc.root), canUndo: true, canRedo: false });
        offerWhatIsMissed(null); // what the update did is marked and can be undone
        rememberAnswer();
        return RIGHT;
    };

    const compareWithProject = async (): Promise<ProjectMapFit> => {
        await lookAgain();
        const asked = base;
        if (!asked || !isAtRest()) return UNKNOWN;
        const answer = await askForProjectMapUpdate(target, asked.text);
        if (!answer.ok) return { kind: 'failed', errorCode: answer.errorCode };
        if (!answer.update) return RIGHT;
        if (base !== asked || !isAtRest()) return UNKNOWN;
        const { text, updateId } = answer.update;
        let fit: ProjectMapFit = UNKNOWN;
        await whileSaving(async () => {
            fit = await writeUpdate(asked, text);
            return get().save.kind !== 'conflict' && (!isUnsaved() || writeUntilSaved());
        });
        if (fit === RIGHT) await reportProjectMapUpdateTaken(target, updateId);
        return fit;
    };

    const update = async () => {
        owesUpdate = true;
        if (isUpdating) return;
        isUpdating = true;
        try {
            while (owesUpdate && isOpen) {
                owesUpdate = false;
                set({ fit: { kind: 'looking' }, ...(get().save.kind === 'saved' ? { save: { kind: 'idle' } } : null) });
                set({ fit: await compareWithProject() });
            }
        } finally {
            isUpdating = false;
        }
    };

    const settleAndSave = async () => {
        finishTyping();
        if (isLeftBehind()) return;
        if (get().draft !== null) remember();
        await save();
    };

    const closeText = () => {
        if (get().draft === null) return;
        set({ draft: null });
        remember();
        void reread();
    };

    return {
        target,
        store,
        open,
        close: async () => {
            isOpen = false;
            await settleAndSave();
        },
        reread: lookAgain,
        update,
        select: (id) => {
            finishTyping();
            set({ selectedId: onMap(get().doc, id) });
        },
        toggleFold: (id) => {
            const { doc, foldedIds, selectedId } = get();
            const next = new Set(foldedIds);
            if (!next.delete(id)) next.add(id);
            const hidesSelected = next.has(id) && selectedId !== null && selectedId !== id
                && projectMapTrail(doc.root, selectedId).some((node) => node.id === id);
            set({ foldedIds: next, ...(hidesSelected ? { selectedId: id } : null) });
        },
        type: (id, field, typed) => {
            const text = tidy[field](typed);
            if (canEdit()) {
                begin();
                set(withRoot(updateProjectMapItem(get().doc.root, id, { [field]: text })));
            }
            return text;
        },
        setKind: (id, kind) => change(() => withRoot(updateProjectMapItem(get().doc.root, id, { kind }))),
        startNaming,
        typeName: (name) => {
            const { namingId, doc } = get();
            if (namingId !== null) set(withRoot(updateProjectMapItem(doc.root, namingId, { name: oneLine(name) })));
        },
        finishNaming,
        addInside: (id) => {
            if (!canEdit()) return;
            finishTyping();
            const place = findProjectMapItem(get().doc.root, id);
            if (place) add(id, place.node.children.length);
        },
        addBelow: (id) => {
            if (!canEdit()) return;
            finishTyping();
            const place = findProjectMapItem(get().doc.root, id);
            if (place) add(place.parent?.id ?? id, place.parent ? place.index + 1 : place.node.children.length);
        },
        remove: (id) => change(() => {
            const { root } = get().doc;
            const place = findProjectMapItem(root, id);
            if (!place?.parent) return {};
            const beside = place.parent.children[place.index + 1] ?? place.parent.children[place.index - 1] ?? place.parent;
            return { ...withRoot(removeProjectMapItem(root, id)), selectedId: beside.id };
        }),
        undo: () => travel(past, future),
        redo: () => travel(future, past),
        openText: async () => {
            finishTyping();
            await save();
            if (get().phase === 'ready') set({ draft: get().text });
        },
        typeText: (draft) => {
            if (get().draft === null) return;
            set({ draft });
            remember(); // the app may end without the page being left
        },
        closeText,
        applyText: () => {
            const { draft, text } = get();
            if (draft === null || draft === text) {
                closeText();
                return;
            }
            past.push(moment());
            future.length = 0;
            set({ ...readText(draft), draft: null, canUndo: true, canRedo: false });
            remember();
            void save();
        },
        settleAndSave,
        makeSure: async () => {
            finishTyping();
            if (get().phase !== 'ready') return false;
            return saving || isUnsaved() ? save() : reread();
        },
        takeTheirs: () => {
            finishTyping();
            const { save: saved, text } = get();
            if (saved.kind !== 'conflict') return;
            if (saved.theirs) {
                const isOwn = isUnsaved();
                show(saved.theirs, saved.theirs.text);
                setAside(text, isOwn);
                remember();
            } else {
                loseMap('nothing');
            }
            catchUp();
        },
        keepMine: async () => {
            finishTyping();
            const { save: saved } = get();
            if (saved.kind !== 'conflict') return;
            const { theirs } = saved;
            base = theirs; // only the version that was shown is written over
            set({ save: { kind: 'idle' } });
            if (theirs) setAside(theirs.text, false);
            remember();
            await save();
        },
        putEarlierAway: () => {
            offerEarlier([]);
            remember();
        },
    };
}
