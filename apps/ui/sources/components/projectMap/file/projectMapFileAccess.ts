import { bytesToHex } from '@noble/hashes/utils';

import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { digest } from '@/platform/digest';
import { planProjectMapIgnoreLines, projectMapFilePath, projectMapIgnoreFilePath } from '@/sync/domains/projectMap/projectMapFile';
import { machineReadFile, machineStatPath, machineWriteFile } from '@/sync/ops/machines';

/** A project's folder on one of the user's computers. */
export type ProjectMapTarget = Readonly<{
    serverId: string | null;
    machineId: string;
    /** Absolute. */
    folder: string;
}>;

/** One version of the map's file. `hash` is of the file's own bytes: what a write says it expects to replace. */
export type ProjectMapVersion = Readonly<{ text: string; hash: string }>;

/** What is where the map should be. `nothing`: the computer looked and there is no file; `notText`: something else than a text file. */
export type ProjectMapThere = Readonly<{ kind: 'file'; version: ProjectMapVersion }> | Readonly<{ kind: 'nothing' | 'notText' }>;

type Failed = Readonly<{ kind: 'failed'; message: string }>;

async function hashOf(bytes: Uint8Array): Promise<string> {
    return bytesToHex(await digest('SHA-256', bytes));
}

/** The text of the bytes, or null when they are not UTF-8. */
function textOf(bytes: Uint8Array, stream = false): string | null {
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream });
    } catch {
        return null;
    }
}

/** The whole characters of bytes that are how `mine` begins: a write that stops halfway may stop in the middle of one. */
function beginningOf(mine: string, bytes: Uint8Array): string | null {
    const all = new TextEncoder().encode(mine);
    return bytes.every((byte, at) => byte === all[at]) ? textOf(bytes, true) : null;
}

/** What this device has of the map: its text, by which a file is known that was written only halfway, and the version of the file it saw last. */
type Known = Readonly<{ text: string; version: ProjectMapVersion | null }>;

async function whatIsIn(bytes: Uint8Array, known: Known): Promise<ProjectMapThere> {
    const hash = await hashOf(bytes);
    if (hash === known.version?.hash) return { kind: 'file', version: known.version }; // the same bytes are the same version
    const text = textOf(bytes) ?? beginningOf(known.text, bytes);
    return text === null ? { kind: 'notText' } : { kind: 'file', version: { text, hash } };
}

export async function readProjectMapFile(target: ProjectMapTarget, known: Known = { text: '', version: null }): Promise<ProjectMapThere | Failed> {
    const path = projectMapFilePath(target.folder);
    const read = await machineReadFile(target.machineId, path, { serverId: target.serverId });
    if (read.success) return whatIsIn(decodeBase64(read.contentBase64), known);
    const found = await machineStatPath(target.machineId, path, { serverId: target.serverId });
    if (found.success && !found.exists) return { kind: 'nothing' };
    if (found.success && found.kind !== 'file') return { kind: 'notText' };
    return { kind: 'failed', message: read.error };
}

/** Whether the project's folder is there. Writing a file makes the folders above it, so this comes before a new one. */
async function findProjectFolder(target: ProjectMapTarget): Promise<Readonly<{ kind: 'there' | 'folderGone' }> | Failed> {
    const found = await machineStatPath(target.machineId, target.folder, { serverId: target.serverId });
    if (!found.success) return { kind: 'failed', message: found.error };
    return { kind: found.exists && found.kind === 'directory' ? 'there' : 'folderGone' };
}

/**
 * Writes a file over the version with `expectedHash` (null: there must be none yet) and reads it back, since a
 * shared folder can take a write and keep only its beginning.
 *
 * - `refused`: the file is not what was expected, and stays as it is.
 * - `differs`: it was written, but is something else now: only the beginning arrived, or somebody else wrote it.
 */
async function writeAndReadBack(target: ProjectMapTarget, path: string, bytes: Uint8Array, expectedHash: string | null): Promise<
    | Readonly<{ kind: 'written'; hash: string }>
    | Readonly<{ kind: 'refused' }>
    | Readonly<{ kind: 'differs'; there: Uint8Array }>
    | Failed
> {
    const written = await machineWriteFile(target.machineId, path, encodeBase64(bytes), { serverId: target.serverId, expectedHash });
    if (!written.success) return written.conflict ? { kind: 'refused' } : { kind: 'failed', message: written.error };
    const read = await machineReadFile(target.machineId, path, { serverId: target.serverId });
    if (!read.success) return { kind: 'failed', message: read.error };
    const there = decodeBase64(read.contentBase64);
    const [hash, hashThere] = await Promise.all([hashOf(bytes), hashOf(there)]);
    return hashThere === hash ? { kind: 'written', hash } : { kind: 'differs', there };
}

/** Writes the map over the version with `expectedHash`. For `refused` and `differs` see above; `there` is what the file is then. */
export async function writeProjectMapFile(target: ProjectMapTarget, text: string, expectedHash: string | null): Promise<
    | Readonly<{ kind: 'written'; version: ProjectMapVersion }>
    | Readonly<{ kind: 'refused' | 'differs'; there: ProjectMapThere }>
    | Readonly<{ kind: 'folderGone' }>
    | Failed
> {
    if (expectedHash === null) {
        const folder = await findProjectFolder(target);
        if (folder.kind !== 'there') return folder.kind === 'failed' ? folder : { kind: 'folderGone' };
    }
    const result = await writeAndReadBack(target, projectMapFilePath(target.folder), new TextEncoder().encode(text), expectedHash);
    if (result.kind === 'failed') return result;
    if (result.kind === 'written') return { kind: 'written', version: { text, hash: result.hash } };
    const known = { text, version: null };
    const there = result.kind === 'differs' ? await whatIsIn(result.there, known) : await readProjectMapFile(target, known);
    if (there.kind === 'failed') return there;
    // It says so already: the answer to an earlier write got lost, or the same was written elsewhere.
    if (there.kind === 'file' && there.version.text === text) return { kind: 'written', version: there.version };
    return { kind: result.kind, there };
}

/**
 * Makes sure the project's Git leaves the map alone, through an ignore file next to it. Lines that are there
 * already stay as they are; `ownRules` says there were some of the user's own. `notWhole`: it was not written as it
 * should be; `before` is what it said, to be put right by hand.
 */
export async function keepProjectMapOutOfGit(target: ProjectMapTarget): Promise<
    | Readonly<{ kind: 'done'; ownRules: boolean }>
    | Readonly<{ kind: 'notWhole'; before: string }>
    | Readonly<{ kind: 'changed' | 'folderGone' }>
    | Failed
> {
    const folder = await findProjectFolder(target);
    if (folder.kind !== 'there') return folder.kind === 'failed' ? folder : { kind: 'folderGone' };

    const path = projectMapIgnoreFilePath(target.folder);
    const options = { serverId: target.serverId };
    const found = await machineStatPath(target.machineId, path, options);
    if (!found.success) return { kind: 'failed', message: found.error };
    let existing: Uint8Array | null = null;
    if (found.exists) {
        const read = await machineReadFile(target.machineId, path, options);
        if (!read.success) return { kind: 'failed', message: read.error };
        existing = decodeBase64(read.contentBase64);
    }
    // Only the lines are looked at, so other encodings do no harm; the bytes that were there are kept.
    const before = existing && new TextDecoder().decode(existing);
    const { add, ownRules } = planProjectMapIgnoreLines(before);
    if (!add) return { kind: 'done', ownRules };

    const addition = new TextEncoder().encode(add);
    const bytes = new Uint8Array((existing?.length ?? 0) + addition.length);
    if (existing) bytes.set(existing);
    bytes.set(addition, existing?.length ?? 0);
    const result = await writeAndReadBack(target, path, bytes, existing && await hashOf(existing));
    if (result.kind === 'failed') return result;
    if (result.kind === 'refused') return { kind: 'changed' };
    return result.kind === 'written' ? { kind: 'done', ownRules } : { kind: 'notWhole', before: before ?? '' };
}
