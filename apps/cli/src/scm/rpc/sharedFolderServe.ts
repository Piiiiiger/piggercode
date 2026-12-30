import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import {
    SCM_OPERATION_ERROR_CODES,
    ScmSharedFolderReadRequestSchema,
    mapScmSharedFolderRequestPaths,
    mapScmSharedFolderResponsePaths,
    parseScmSharedFolderInnerRequest,
    readFailureReason,
    type ScmSharedFolderReadInnerRequest,
    type ScmSharedFolderReadMethod,
    type ScmSharedFolderReadResponse,
} from '@piggercode/protocol';

import { admitSharedFolderRequest, realpathOrNull } from '@/integrations/folderShare/admitSharedFolderRequest';
import { isWithin } from '@/integrations/folderShare/sharedFolderMounts';
import { fromSharedFolderPath, toSharedFolderPath } from '@/integrations/folderShare/sharedFolderPaths';
import { refuseSharedFolderRequest as refused } from '@/integrations/folderShare/sharedFolderRefusal';
import { resolveRealPathForAuthorization } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemPathAuthorization';
import { inspectGitCheckoutIdentity } from '@/scm/backends/git/checkoutIdentity';
import { runScmCommandsForSharedFolderRead } from '@/scm/runtime';

import type { ScmRepositoryGuard } from './dispatch';

/**
 * What a read for a shared folder may read: the repository the guard lets it run in (asked once the repository is
 * found), and the worktrees inside the folder besides its own place.
 */
export type ScmSharedFolderReadScope = Readonly<{
    repositoryGuard: ScmRepositoryGuard;
    readableWorktree: (worktreePath: string) => Promise<boolean>;
}>;

/** Runs a read through the route of its own handler, here, with `cwd` set and confined to `scope`. */
export type ScmSharedFolderReadRunner = <M extends ScmSharedFolderReadMethod>(
    method: M,
    request: ScmSharedFolderReadInnerRequest<M>,
    scope: ScmSharedFolderReadScope,
) => Promise<ScmSharedFolderReadResponse<M>>;

const OUTSIDE_FOLDER_MESSAGE =
    'This repository reaches outside the shared folder (its root or where it keeps its history is elsewhere), so it is not read from here.';

const outsideFolder = () => refused(
    SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
    OUTSIDE_FOLDER_MESSAGE,
    { code: 'shared_repository_outside' },
);

/** The real path of `candidate`, which must exist, when it lies in the folder (`folderReal`, a real path). */
async function existingInFolder(candidate: string, folderReal: string): Promise<string | null> {
    const real = await realpathOrNull(candidate);
    return real !== null && isWithin(real, folderReal) ? real : null;
}

/**
 * The real path of `candidate` when it lies in the folder, also when it is gone (a worktree git still lists): its
 * deepest existing part is resolved, as path authorization resolves a path.
 */
async function namedInFolder(candidate: string, folderReal: string): Promise<string | null> {
    const real = await resolveRealPathForAuthorization(candidate, process.platform);
    return isWithin(real, folderReal) ? real : null;
}

/** Where a Sapling checkout keeps its history: its `.sl`, and the store a shared checkout reads (`.sl/sharedpath`). */
async function saplingStoresOf(rootPath: string): Promise<string[]> {
    const own = join(rootPath, '.sl');
    const shared = await readFile(join(own, 'sharedpath'), 'utf8').then((text) => text.trim(), () => '');
    return shared ? [own, resolve(own, shared)] : [own];
}

/**
 * Lets a read run only in a repository wholly inside the folder (`folderReal`, a real path): its root and where it
 * keeps its history (git: its git and common directories; Sapling: `.sl` and a shared store), all existing there.
 * Asked once the repository is found, before the read runs; what it reads to decide stays on this computer.
 */
export function createSharedFolderRepositoryGuard(folderReal: string): ScmRepositoryGuard {
    const outside = outsideFolder();
    const allInFolder = async (paths: readonly string[]) =>
        (await Promise.all(paths.map((path) => existingInFolder(path, folderReal)))).every((real) => real !== null);
    return async ({ cwd, detection }) => {
        const { rootPath, mode } = detection;
        if (rootPath === null || !(await allInFolder([rootPath]))) return outside;
        if (mode === '.sl') return (await allInFolder(await saplingStoresOf(rootPath))) ? null : outside;
        if (mode !== '.git') return outside;
        const identity = await inspectGitCheckoutIdentity({ cwd });
        if (identity === null) return outside;
        return (await allInFolder([identity.worktreePath, identity.gitDirPath, identity.commonDirPath])) ? null : outside;
    };
}

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * A refusal this computer passes on, with its own paths as the server knows them (an error and the names in its
 * reason can quote a path): each path in `shownAs` written as its name there, the longest first, each place in the
 * text once.
 */
function withoutOwnPaths(response: unknown, shownAs: ReadonlyMap<string, string>): unknown {
    if (typeof response !== 'object' || response === null) return response;
    const { error } = response as { error?: unknown };
    if (typeof error !== 'string') return response;
    const reason = readFailureReason(response);
    const paths = [...shownAs.keys()]
        .filter((path) => path !== '' && path !== '/')
        .sort((left, right) => right.length - left.length);
    if (paths.length === 0) return response;
    const pattern = new RegExp(paths.map(escapeRegExp).join('|'), 'g');
    const asShown = (text: string) => text.replace(pattern, (path) => shownAs.get(path) ?? path);
    return {
        ...response,
        error: asShown(error),
        ...(reason?.params ? {
            failureReason: {
                code: reason.code,
                params: Object.fromEntries(Object.entries(reason.params).map(([name, value]) => [name, asShown(value)])),
            },
        } : {}),
    };
}

/**
 * Serves a read that the server a folder is shared with asks for (`scm.sharedFolder.read`), confined as the folder is
 * there: admitted by `admitSharedFolderRequest`, as git runs the repository's own configuration (hooks, filters), and
 * only for a repository wholly inside the folder (`createSharedFolderRepositoryGuard`). Its commands run confined to
 * such a read (`runScmCommandsForSharedFolderRead`) and end once `signal` aborts, when the server stops waiting. Paths
 * go back relative to the folder, and none of this computer's own.
 */
export async function serveScmSharedFolderRead(
    input: unknown,
    runRead: ScmSharedFolderReadRunner,
    signal?: AbortSignal,
): Promise<unknown> {
    const parsed = ScmSharedFolderReadRequestSchema.safeParse(input);
    if (!parsed.success) {
        return refused(SCM_OPERATION_ERROR_CODES.INVALID_REQUEST, 'Invalid shared folder source control request.');
    }
    const { folder, path, method } = parsed.data;
    const admitted = await admitSharedFolderRequest({ folder, path });
    if (admitted.refusal) return admitted.refusal;
    const { home, folderReal, placeReal: cwd } = admitted;

    const inner = parseScmSharedFolderInnerRequest(method, parsed.data.request);
    if (inner === null) {
        return refused(SCM_OPERATION_ERROR_CODES.INVALID_REQUEST, 'Invalid source control request.');
    }
    const request = await mapScmSharedFolderRequestPaths(method, inner, async (folderPath) => {
        const named = fromSharedFolderPath(folderReal, folderPath);
        return named === null ? null : existingInFolder(named, folderReal);
    });
    const response = await runScmCommandsForSharedFolderRead(signal, () => runRead(method, { ...request, cwd }, {
        repositoryGuard: createSharedFolderRepositoryGuard(folderReal),
        readableWorktree: async (worktreePath) => (await existingInFolder(worktreePath, folderReal)) !== null,
    }));
    const mapped = await mapScmSharedFolderResponsePaths(method, response, async (responsePath) => {
        const real = await namedInFolder(responsePath, folderReal);
        return real === null ? null : toSharedFolderPath(folderReal, real);
    });
    // The folder may be a link to a place outside the home: its real place is shown as the folder.
    return withoutOwnPaths(
        mapped ?? outsideFolder(),
        new Map([[home, '~'], [homedir(), '~'], [folderReal, `~/${folder}`]]),
    );
}
