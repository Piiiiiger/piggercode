import type { LocalPetSourceMetadata } from '@/sync/domains/pets/localPetSourceMetadata';
import { areAccountSettingsJsonValuesEqual } from '@/sync/domains/settings/accountSettingsStructuralEquality';
import { tryParseLocalSettings } from '@/sync/domains/settings/localSettings';
import { parseLocalPetSourcesBySourceKey } from '@/sync/domains/state/persistence';
import { storage } from '@/sync/domains/state/storage';
import { emitTauriEvent, invokeTauri, listenTauriEvent } from '@/utils/platform/tauri';
import { fireAndForget } from '@/utils/system/fireAndForget';

/** Sent by a desktop window when its local settings or local pet library changed. */
export const DESKTOP_LOCAL_STATE_CHANGED_EVENT = 'desktop_local_state_changed';
export const DESKTOP_RECORD_LOCAL_STATE_CHANGES_COMMAND = 'desktop_record_local_state_changes';
export const DESKTOP_READ_LOCAL_STATE_CHANGES_COMMAND = 'desktop_read_local_state_changes';

type LocalSettingsChanges = Readonly<Record<string, unknown>>;
/** By source key: the new entry, or null when the pet was removed. */
type LocalPetSourceChanges = Readonly<Record<string, LocalPetSourceMetadata | null>>;

type DesktopLocalStateChanges = Readonly<{
    localSettings?: LocalSettingsChanges;
    localPetSources?: LocalPetSourceChanges;
}>;

type DesktopLocalStateAnnouncement = DesktopLocalStateChanges & Readonly<{
    v: 1;
    senderId: string;
}>;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readChanges(payload: unknown): DesktopLocalStateChanges | null {
    if (!isRecord(payload)) return null;
    return {
        ...(isRecord(payload.localSettings) ? { localSettings: payload.localSettings } : {}),
        ...(isRecord(payload.localPetSources) ? { localPetSources: payload.localPetSources as LocalPetSourceChanges } : {}),
    };
}

function readAnnouncement(payload: unknown): DesktopLocalStateAnnouncement | null {
    if (!isRecord(payload) || payload.v !== 1 || typeof payload.senderId !== 'string') return null;
    const changes = readChanges(payload);
    if (!changes) return null;
    return {
        v: 1,
        senderId: payload.senderId,
        ...changes,
    };
}

/** The keys whose values differ, with their new values (a key that disappeared is not a change: settings keep every key). */
function changedEntries<T>(previous: Readonly<Record<string, T>>, next: Readonly<Record<string, T>>): Record<string, T> {
    const changes: Record<string, T> = {};
    for (const [key, value] of Object.entries(next)) {
        if (!areAccountSettingsJsonValuesEqual(previous[key], value)) changes[key] = value;
    }
    return changes;
}

function changedPetSources(
    previous: Readonly<Record<string, LocalPetSourceMetadata>>,
    next: Readonly<Record<string, LocalPetSourceMetadata>>,
): Record<string, LocalPetSourceMetadata | null> {
    const changes: Record<string, LocalPetSourceMetadata | null> = changedEntries(previous, next);
    for (const key of Object.keys(previous)) {
        if (!(key in next)) changes[key] = null;
    }
    return changes;
}

function isEmpty(record: Readonly<Record<string, unknown>>): boolean {
    return Object.keys(record).length === 0;
}

function createSenderId(): string {
    return `window-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/**
 * Keeps this device's local state the same in every window of the desktop app.
 *
 * The desktop app runs two webviews, the main window and the pet overlay, and each loads its own store from storage
 * when it starts. Without this, a local setting or local pet changed in one (the pet chosen for this device in
 * Settings) stayed unseen in the other until the app restarted, and the other's next write of its whole stale copy
 * (dismissing a bubble, tucking the pet) put the old values back.
 *
 * Each window announces what changed, key by key, on a Tauri event, and every other window merges those changes into
 * its own copy, in memory only: the announcing window saved them, and a window writes storage only for its own
 * changes, whose save then carries everything it has taken. So a window that missed a change (it was still starting)
 * cannot write it back over when it takes a later one, and two edits to different settings made at nearly the same
 * moment in two windows both stay in both copies, reaching storage with the next save. The values travel in the event
 * rather than being read back from storage, because WebKit does not reliably show one webview's localStorage writes to
 * another (WebKit bug 225344).
 *
 * A window starts this from its first render (`app/_layout.tsx` `RootLayout`). Each announcement also records its
 * per-key delta (including explicit `null` tombstones for removed local pet sources) in the Tauri process's in-memory
 * ledger, and a newly opened or recreated window (`pet_overlay` on first pet selection, or `main` reopening from
 * menu-bar mode) reads that ledger once on startup while skipping any key this window already edited or received live.
 *
 * Starts announcing and taking local state for this window and returns the stop. Desktop (Tauri) windows only.
 */
export function startDesktopLocalStateSync(): () => void {
    const senderId = createSenderId();
    const settledSettingsKeys = new Set<string>();
    const settledPetSourceKeys = new Set<string>();
    let takingAnnouncement = false;
    let stopped = false;
    let stopListening: (() => void) | null = null;

    const markSettledKeys = (changes: DesktopLocalStateChanges) => {
        if (changes.localSettings) {
            for (const key of Object.keys(changes.localSettings)) {
                settledSettingsKeys.add(key);
            }
        }
        if (changes.localPetSources) {
            for (const key of Object.keys(changes.localPetSources)) {
                settledPetSourceKeys.add(key);
            }
        }
    };

    const announce = (announcement: DesktopLocalStateChanges) => {
        fireAndForget(
            invokeTauri<void>(DESKTOP_RECORD_LOCAL_STATE_CHANGES_COMMAND, { payload: announcement }),
            { tag: 'desktopLocalStateSync.record' },
        );
        fireAndForget(
            emitTauriEvent<DesktopLocalStateAnnouncement>(DESKTOP_LOCAL_STATE_CHANGED_EVENT, { v: 1, senderId, ...announcement }),
            { tag: 'desktopLocalStateSync.announce' },
        );
    };

    const applyChanges = (
        changes: DesktopLocalStateChanges,
        options: Readonly<{ markSettled: boolean; skipSettled: boolean }>,
    ) => {
        const nextLocalSettingsChanges = changes.localSettings
            ? (options.skipSettled
                ? Object.fromEntries(
                    Object.entries(changes.localSettings).filter(([key]) => !settledSettingsKeys.has(key)),
                )
                : changes.localSettings)
            : undefined;
        const nextLocalPetSourceChanges = changes.localPetSources
            ? (options.skipSettled
                ? Object.fromEntries(
                    Object.entries(changes.localPetSources).filter(([key]) => !settledPetSourceKeys.has(key)),
                ) as LocalPetSourceChanges
                : changes.localPetSources)
            : undefined;
        if (options.markSettled) {
            markSettledKeys({
                ...(nextLocalSettingsChanges ? { localSettings: nextLocalSettingsChanges } : {}),
                ...(nextLocalPetSourceChanges ? { localPetSources: nextLocalPetSourceChanges } : {}),
            });
        }
        takingAnnouncement = true;
        try {
            if (nextLocalSettingsChanges && !isEmpty(nextLocalSettingsChanges)) {
                // Null when the merged settings do not parse at all: everything is kept (the parser's own answer to
                // that is every default, which must not replace settings this window holds).
                const localSettings = tryParseLocalSettings({
                    ...storage.getState().localSettings,
                    ...nextLocalSettingsChanges,
                });
                if (localSettings) storage.getState().replaceLocalSettingsFromOtherWindow(localSettings);
            }
            if (nextLocalPetSourceChanges && !isEmpty(nextLocalPetSourceChanges)) {
                const sources = { ...storage.getState().localPetSourcesBySourceKey };
                for (const [sourceKey, entry] of Object.entries(nextLocalPetSourceChanges)) {
                    if (entry === null) {
                        delete sources[sourceKey];
                        continue;
                    }
                    // Each entry is read on its own: one that does not read is skipped, whatever was under its key stays.
                    const readEntry = parseLocalPetSourcesBySourceKey({ [sourceKey]: entry })?.[sourceKey];
                    if (readEntry) sources[sourceKey] = readEntry;
                }
                storage.getState().replaceLocalPetSourcesFromOtherWindow(sources);
            }
        } finally {
            takingAnnouncement = false;
        }
    };

    const takeAnnouncement = (payload: unknown) => {
        const announcement = readAnnouncement(payload);
        if (!announcement || announcement.senderId === senderId || stopped) return;
        applyChanges(announcement, { markSettled: true, skipSettled: false });
    };

    fireAndForget(
        listenTauriEvent<unknown>(DESKTOP_LOCAL_STATE_CHANGED_EVENT, takeAnnouncement).then((stop) => {
            if (stopped) stop();
            else stopListening = stop;
        }),
        { tag: 'desktopLocalStateSync.listen' },
    );

    fireAndForget(
        invokeTauri<unknown>(DESKTOP_READ_LOCAL_STATE_CHANGES_COMMAND).then((payload) => {
            if (stopped) return;
            const changes = readChanges(payload);
            if (!changes) return;
            applyChanges(changes, { markSettled: false, skipSettled: true });
        }),
        { tag: 'desktopLocalStateSync.catchUp' },
    );

    const unsubscribe = storage.subscribe((state, previous) => {
        // What this window just took from another is not news to anyone.
        if (takingAnnouncement) return;
        if (
            state.localSettings === previous.localSettings
            && state.localPetSourcesBySourceKey === previous.localPetSourcesBySourceKey
        ) {
            return;
        }
        const localSettings = changedEntries(previous.localSettings, state.localSettings);
        const localPetSources = changedPetSources(previous.localPetSourcesBySourceKey, state.localPetSourcesBySourceKey);
        if (isEmpty(localSettings) && isEmpty(localPetSources)) return;
        const changes: DesktopLocalStateChanges = {
            ...(isEmpty(localSettings) ? {} : { localSettings }),
            ...(isEmpty(localPetSources) ? {} : { localPetSources }),
        };
        markSettledKeys(changes);
        announce(changes);
    });

    return () => {
        stopped = true;
        unsubscribe();
        stopListening?.();
    };
}
