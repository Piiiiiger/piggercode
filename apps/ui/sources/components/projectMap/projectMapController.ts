import { createStore, type StoreApi } from 'zustand/vanilla';

import {
    findProjectMapItem,
    insertProjectMapItem,
    projectMapTrail,
    removeProjectMapItem,
    updateProjectMapItem,
} from '@/sync/domains/projectMap/projectMapEdits';
import {
    asProjectMapFileSays,
    createProjectMapItem,
    keepProjectMapIds,
    parseProjectMap,
    projectMapCanBeEdited,
    serializeProjectMap,
    type ProjectMapDoc,
    type ProjectMapItemKind,
} from '@/sync/domains/projectMap/projectMapFile';

import { isSameProjectMapDeviceRecord, readProjectMapDeviceRecord, writeProjectMapDeviceRecord } from './file/projectMapDeviceRecord';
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
    /** The text before a change made elsewhere, until it is put away. */
    earlier: string | null;
    /** Why the file could not be read again; the map keeps showing what was read last. */
    rereadFailure: string | null;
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
    earlier: null,
    rereadFailure: null,
    selectedId: null,
    namingId: null,
    foldedIds: new Set(),
    canUndo: false,
    canRedo: false,
};

const oneLine = (text: string) => text.replace(/\s*\n\s*/g, ' ').trim();

export type ProjectMapTextField = 'name' | 'desc' | 'path' | 'note';

/** What was typed, the way an item can hold it. */
const tidy: Readonly<Record<ProjectMapTextField, (typed: string) => string>> = {
    name: oneLine,
    desc: oneLine,
    path: (typed) => oneLine(typed.replace(/`/g, '')),
    note: (typed) => typed.replace(/^\n+|\s+$/g, ''),
};

/** The controller of one open project map: the only thing that changes it, and that reads and writes its file. */
export type ProjectMapController = Readonly<{
    target: ProjectMapTarget;
    store: StoreApi<ProjectMapState>;
    /** Reads the file and shows it. Also the way to try again after a failure. */
    open: () => Promise<void>;
    /** Reads the file again, for a page that is looked at again. Does nothing while something is changed or saved. */
    reread: () => Promise<void>;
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
    /**
     * Saves the map for its text to be changed as a whole; until that ends, no other version comes in under it.
     * False when there turns out to be no map any more.
     */
    openText: () => Promise<boolean>;
    /** Ends that without a change. */
    closeText: () => void;
    /** Ends that: the map becomes what the text says. */
    applyText: (text: string) => void;
    /** Finishes what is being typed, and saves it. */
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
    let isTextOpen = false;
    const past: Moment[] = [];
    const future: Moment[] = [];
    let saving: Promise<boolean> | null = null;

    const moment = (): Moment => {
        const { doc, text, editable, selectedId } = get();
        return { doc, text, editable, selectedId };
    };
    const canEdit = () => get().phase === 'ready' && get().editable;
    const isUnsaved = () => get().phase === 'ready' && get().text !== base?.text;
    const onMap = (doc: ProjectMapDoc, id: string | null) => (id !== null && findProjectMapItem(doc.root, id) ? id : null);

    /** What this page last read from the device, or left on it. */
    let kept = readProjectMapDeviceRecord(target);

    const remember = () => {
        const unsaved = isUnsaved() ? get().text : null;
        // Once there was a choice to make, it is asked again after the page was closed, whatever the file says by then.
        const seen = unsaved !== null && get().save.kind === 'conflict' ? null : base;
        kept = { seen, earlier: get().earlier, unsaved };
        writeProjectMapDeviceRecord(target, kept);
    };

    /** The same after an answer. That can come late, to a page that was closed: what a page opened since left on the device stays. */
    const rememberAnswer = () => {
        if (isSameProjectMapDeviceRecord(readProjectMapDeviceRecord(target), kept)) remember();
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
            ...readText(text), phase: 'ready', failure: null, rereadFailure: null, namingId: null, save: { kind: 'idle' }, canUndo: false, canRedo: false,
        });
    };

    const showNoMap = (phase: 'nothing' | 'notText', earlier: string | null) => {
        base = null;
        forgetHistory();
        set({ ...INITIAL, phase, earlier });
    };

    /* ---- saving ---- */

    /** True when the newest text is in the file; false when it is not, also because the file turned out to be another one. */
    async function writeUntilSaved(): Promise<boolean> {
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
        } finally {
            saving = null;
        }
    }

    /** Gets the newest text into the file. After a save that failed, and with nothing to save any more, the file is looked at again. */
    const save = (): Promise<boolean> => {
        if (saving) return saving; // it goes on until the newest text is saved
        const { save: saved } = get();
        if (saved.kind === 'conflict') return Promise.resolve(false);
        if (!isUnsaved()) return saved.kind === 'failed' ? reread() : Promise.resolve(true);
        saving = writeUntilSaved();
        return saving;
    };

    const loseMap = (phase: 'nothing' | 'notText') => {
        finishTyping(); // what is being typed can still be read afterwards
        showNoMap(phase, get().text);
        rememberAnswer();
    };

    /** The file is another one than this page knows. With an edit made here, only the user decides from now on which of the two it gets. */
    const meetOther = (there: ProjectMapThere) => {
        const { text } = get();
        if (there.kind !== 'notText' && (before || isUnsaved())) {
            set({ save: { kind: 'conflict', theirs: there.kind === 'file' ? there.version : null }, rereadFailure: null });
            rememberAnswer();
        } else if (there.kind === 'file') {
            show(there.version, there.version.text);
            if (there.version.text !== text) set({ earlier: text });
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
        set({ ...back, selectedId: onMap(back.doc, back.selectedId), canUndo: past.length > 0, canRedo: future.length > 0 });
        remember();
        void save();
    };

    /* ---- the file, read ---- */

    const showFirst = (found: ProjectMapThere) => {
        kept = readProjectMapDeviceRecord(target);
        const { seen, earlier, unsaved } = kept;
        if (found.kind !== 'file') {
            showNoMap(found.kind, unsaved ?? seen?.text ?? earlier);
            remember();
            return;
        }
        const { version } = found;
        if (unsaved !== null && unsaved !== version.text) {
            // It still belongs to the version it was made on: only the user decides to write it over another one.
            show(seen, unsaved);
            set({ earlier });
            if (seen?.hash === version.hash) void save();
            else meetOther(found);
            return;
        }
        show(version, version.text);
        set({ earlier: unsaved === null && seen !== null && seen.text !== version.text ? seen.text : earlier });
        remember();
    };

    /** Reads the file, knowing what this page has of it or, before it shows any, what this device kept. */
    const read = () => {
        if (get().phase === 'ready') return readProjectMapFile(target, { text: get().text, version: base });
        const { seen, unsaved } = readProjectMapDeviceRecord(target);
        return readProjectMapFile(target, { text: unsaved ?? '', version: seen });
    };

    const open = async () => {
        set({ phase: 'loading', failure: null });
        const found = await read();
        if (found.kind === 'failed') set({ phase: 'failed', failure: found.message });
        else showFirst(found);
    };

    const mayReread = () => !before && !isTextOpen && !saving && get().phase !== 'loading' && get().save.kind !== 'conflict';

    /** Looks at the file again. True when it says what the map says, and is the one this page knew. */
    const reread = async (): Promise<boolean> => {
        if (!mayReread()) return false;
        const asked = base;
        const { phase, text } = get();
        const found = await read();
        // Something was changed or saved here meanwhile: a save finds out by itself whether the file is another one.
        if (!mayReread() || base !== asked || get().text !== text || get().phase !== phase) return false;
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

    return {
        target,
        store,
        open,
        reread: async () => { await reread(); },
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
            isTextOpen = get().phase === 'ready';
            return isTextOpen;
        },
        closeText: () => { isTextOpen = false; },
        applyText: (text) => {
            isTextOpen = false;
            if (get().phase !== 'ready') return;
            finishTyping();
            if (text === get().text) return;
            past.push(moment());
            future.length = 0;
            set({ ...readText(text), canUndo: true, canRedo: false });
            remember();
            void save();
        },
        settleAndSave: async () => {
            finishTyping();
            await save();
        },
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
                show(saved.theirs, saved.theirs.text);
                set({ earlier: text });
                remember();
            } else {
                loseMap('nothing');
            }
        },
        keepMine: async () => {
            finishTyping();
            const { save: saved } = get();
            if (saved.kind !== 'conflict') return;
            const { theirs } = saved;
            base = theirs; // only the version that was shown is written over
            set({ save: { kind: 'idle' }, ...(theirs ? { earlier: theirs.text } : null) });
            remember();
            await save();
        },
        putEarlierAway: () => {
            set({ earlier: null });
            remember();
        },
    };
}
