import type {
    ScmChangesSince,
    ScmDiffCommitRequest,
    ScmDiffCommitResponse,
    ScmDiffFileRequest,
    ScmDiffFileResponse,
    ScmFileChange,
    ScmLogEntry,
    ScmLogListRequest,
    ScmLogListResponse,
} from '@piggercode/protocol';
import { SCM_OPERATION_ERROR_CODES } from '@piggercode/protocol';
import type { ScmBackendContext } from '../../../types';
import { normalizeCommitRef, normalizeRepoRootRelativePath, runScmCommand, type ScmExecResult } from '../../../runtime';

const GIT_LOG_FIELDS_PER_ENTRY = 7;

function parseGitLogEntries(rawOutput: string): ScmLogEntry[] {
    const rows: string[][] = [];
    let currentRow: string[] = [];
    let fieldStart = 0;

    for (let index = 0; index < rawOutput.length; index += 1) {
        if (rawOutput.charCodeAt(index) !== 0) {
            continue;
        }

        currentRow.push(rawOutput.slice(fieldStart, index));
        fieldStart = index + 1;

        if (currentRow.length === GIT_LOG_FIELDS_PER_ENTRY) {
            rows.push(currentRow);
            currentRow = [];
        }
    }

    return rows.map((row) => {
        const timestampSeconds = Number(row[4] || 0);
        const timestampRaw = Number.isFinite(timestampSeconds) ? timestampSeconds * 1000 : 0;
        return {
            sha: row[0] || '',
            shortSha: row[1] || '',
            authorName: row[2] || '',
            authorEmail: row[3] || '',
            timestamp: Number.isFinite(timestampRaw) ? timestampRaw : 0,
            subject: row[5] || '',
            body: row[6] || '',
        };
    });
}

/** The commit `ref` names; null when the repository has none by that name, as for HEAD before the first commit. */
async function resolveGitCommit(cwd: string, ref: string): Promise<{ ok: true; commit: string | null } | { ok: false; failed: ScmExecResult }> {
    const found = await runScmCommand({ bin: 'git', cwd, args: ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], timeoutMs: 10_000 });
    if (found.success) return { ok: true, commit: found.stdout.trim() };
    return found.exitCode === 1 && !found.timedOut && !found.outputLimitExceeded ? { ok: true, commit: null } : { ok: false, failed: found };
}

/** Git accepts its format-specific empty tree as a diff base without writing an object or changing the index. */
async function resolveGitEmptyTree(cwd: string): Promise<ScmExecResult> {
    return await runScmCommand({ bin: 'git', cwd, args: ['hash-object', '-t', 'tree', '--stdin'], stdin: '', timeoutMs: 10_000 });
}

export async function gitDiffFile(input: {
    context: ScmBackendContext;
    request: ScmDiffFileRequest;
}): Promise<ScmDiffFileResponse> {
    const { context, request } = input;
    const normalized = normalizeRepoRootRelativePath(request.path);
    if (!normalized.ok) {
        return {
            success: false,
            errorCode: SCM_OPERATION_ERROR_CODES.INVALID_PATH,
            error: normalized.error,
        };
    }
    const area = request.area ?? 'pending';
    const args =
        area === 'included'
            ? ['diff', '--no-ext-diff', '--cached', '--', normalized.pathspec]
            : area === 'both'
                ? ['diff', '--no-ext-diff', 'HEAD', '--', normalized.pathspec]
                : ['diff', '--no-ext-diff', '--', normalized.pathspec];
    let result = await runScmCommand({ bin: 'git', cwd: context.cwd, args, timeoutMs: 10_000 });
    if (area === 'both' && !result.success && result.exitCode !== 1 && !result.timedOut && !result.outputLimitExceeded) {
        const head = await resolveGitCommit(context.cwd, 'HEAD');
        if (head.ok && head.commit === null) {
            const emptyTree = await resolveGitEmptyTree(context.cwd);
            if (!emptyTree.success) {
                return { success: false, errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED, error: emptyTree.stderr || 'Failed to resolve empty tree' };
            }
            result = await runScmCommand({ bin: 'git', cwd: context.cwd, args: ['diff', '--no-ext-diff', emptyTree.stdout.trim(), '--', normalized.pathspec], timeoutMs: 10_000 });
        }
    }
    // git diff uses exit code 1 to indicate "differences found". Treat that as success so
    // callers can still render patches.
    const diffCommandOk =
        result.success || (result.exitCode === 1 && !result.timedOut && !result.outputLimitExceeded);
    if (!diffCommandOk) {
        return {
            success: false,
            errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
            error: result.stderr || 'Failed to load file diff',
        };
    }

    const diff = result.stdout ?? '';
    if (diff.trim().length > 0 || area === 'included') {
        return { success: true, diff };
    }

    const repoRoot = context.detection.rootPath ?? context.cwd;
    const relativePath = normalized.relativePath;
    if (!repoRoot || !relativePath || relativePath === '.') {
        return { success: true, diff };
    }

    // git diff does not report untracked file diffs. Detect untracked files and synthesize
    // an add diff against /dev/null so UI can show a meaningful patch.
    const untrackedCheck = await runScmCommand({
        bin: 'git',
        cwd: repoRoot,
        args: ['ls-files', '--others', '--exclude-standard', '-z', '--', normalized.pathspec],
        timeoutMs: 10_000,
    });
    if (!untrackedCheck.success) {
        return { success: false, errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED, error: untrackedCheck.stderr || 'Failed to inspect untracked file' };
    }
    const isUntracked =
        typeof untrackedCheck.stdout === 'string'
        && untrackedCheck.stdout.split('\0').includes(relativePath);

    if (!isUntracked) {
        return { success: true, diff };
    }

    const untrackedDiff = await runScmCommand({
        bin: 'git',
        cwd: repoRoot,
        args: ['diff', '--no-ext-diff', '--no-index', '--', '/dev/null', relativePath],
        timeoutMs: 10_000,
    });
    const untrackedDiffOk =
        untrackedDiff.success || (untrackedDiff.exitCode === 1 && !untrackedDiff.timedOut && !untrackedDiff.outputLimitExceeded);
    return untrackedDiffOk
        ? { success: true, diff: untrackedDiff.stdout }
        : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED, error: untrackedDiff.stderr || 'Failed to load untracked file diff' };
}

export async function gitDiffCommit(input: {
    context: ScmBackendContext;
    request: ScmDiffCommitRequest;
}): Promise<ScmDiffCommitResponse> {
    const { context, request } = input;
    const commitRef = normalizeCommitRef(request.commit);
    if (!commitRef.ok) {
        return {
            success: false,
            errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
            error: commitRef.error,
        };
    }
    const result = await runScmCommand({
        bin: 'git',
        cwd: context.cwd,
        args: ['show', '--no-ext-diff', '--patch', '--format=fuller', commitRef.commit],
        timeoutMs: 15_000,
    });
    return result.success
        ? { success: true, diff: result.stdout }
        : {
            success: false,
            errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
            error: result.stderr || 'Failed to load commit diff',
        };
}

/** `git diff --name-status --no-renames -z`: a letter and a path, again and again. */
function parseGitNameStatus(output: string): Map<string, ScmFileChange['kind']> {
    const fields = output.split('\0');
    const changes = new Map<string, ScmFileChange['kind']>();
    for (let at = 0; at + 1 < fields.length; at += 2) {
        changes.set(fields[at + 1]!, fields[at] === 'A' ? 'added' : fields[at] === 'D' ? 'deleted' : 'modified');
    }
    return changes;
}

const asFileChanges = (changes: ReadonlyMap<string, ScmFileChange['kind']>): ScmFileChange[] => (
    [...changes].map(([path, kind]) => ({ path, kind }))
);

/**
 * What has changed in `cwd` since a commit, with paths relative to `cwd`. Git compares the two states themselves, so a
 * merged branch, an amended commit and a switched branch count for what became of the files, whatever the order and the
 * dates of the commits. `range` is what `git log` needs to list the commits in between; null when there are none.
 */
async function gitChangesSince(cwd: string, since: string | null): Promise<
    { ok: true; changes: ScmChangesSince; range: string | null } | { ok: false; failed: ScmExecResult }
> {
    const git = async (...args: string[]): Promise<ScmExecResult> => await runScmCommand({ bin: 'git', cwd, args, timeoutMs: 15_000 });
    const compare = async (...states: string[]): Promise<ScmExecResult> => (
        await git('diff', '--no-ext-diff', '--name-status', '--no-renames', '-z', '--relative', ...states)
    );

    const head = await resolveGitCommit(cwd, 'HEAD');
    if (!head.ok) return head;
    const from = since === null ? null : await resolveGitCommit(cwd, since);
    if (from && !from.ok) return from;
    const emptyTree = await resolveGitEmptyTree(cwd);
    if (!emptyTree.success) return { ok: false, failed: emptyTree };
    const nothing = emptyTree.stdout.trim();

    let committed: ScmFileChange[] | null = null;
    if (from === null || from.commit !== null) {
        const result = await compare(from?.commit ?? nothing, head.commit ?? nothing);
        if (!result.success) return { ok: false, failed: result };
        committed = asFileChanges(parseGitNameStatus(result.stdout));
    }

    const inFiles = await compare(head.commit ?? nothing);
    if (!inFiles.success) return { ok: false, failed: inFiles };
    const untracked = await git('ls-files', '--others', '--exclude-standard', '-z');
    if (!untracked.success) return { ok: false, failed: untracked };
    const uncommitted = parseGitNameStatus(inFiles.stdout);
    for (const listed of untracked.stdout.split('\0')) {
        const path = listed.replace(/\/$/, ''); // a repository inside this one is listed as a folder
        // A file that Git was told to forget, and is still there, is in both lists.
        if (path) uncommitted.set(path, uncommitted.get(path) === 'deleted' ? 'modified' : 'added');
    }
    return {
        ok: true,
        changes: { head: head.commit, committed, uncommitted: asFileChanges(uncommitted) },
        range: committed === null || head.commit === null ? null : from?.commit ? `${from.commit}..${head.commit}` : head.commit,
    };
}

export async function gitLogList(input: {
    context: ScmBackendContext;
    request: ScmLogListRequest;
}): Promise<ScmLogListResponse> {
    const { context, request } = input;
    const limit = request.limit ?? 50;
    const skip = request.skip ?? 0;
    const failure = (failed: ScmExecResult, what: string): ScmLogListResponse => ({
        success: false,
        errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
        error: failed.stderr || what,
    });

    let compared: Awaited<ReturnType<typeof gitChangesSince>> | null = null;
    if (request.since !== undefined) {
        const since = request.since === null ? null : normalizeCommitRef(request.since);
        if (since && !since.ok) {
            return { success: false, errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST, error: since.error };
        }
        compared = await gitChangesSince(context.cwd, since && since.commit);
        // Too much to list is no failure that a second try would mend: the answer then has no `changes`.
        if (!compared.ok && !compared.failed.outputLimitExceeded) return failure(compared.failed, 'Failed to compare with the commit');
        if (!compared.ok || compared.range === null) {
            return { success: true, entries: [], ...(compared.ok ? { changes: compared.changes } : {}) };
        }
    }
    const log = await runScmCommand({
        bin: 'git',
        cwd: context.cwd,
        args: [
            'log',
            `--max-count=${limit}`,
            `--skip=${skip}`,
            '--pretty=format:%H%x00%h%x00%an%x00%ae%x00%at%x00%s%x00%b%x00',
            ...(compared?.range ? [compared.range, '--', '.'] : []),
        ],
        timeoutMs: 15_000,
    });
    if (!log.success) return failure(log, 'Failed to list commits');
    return { success: true, entries: parseGitLogEntries(log.stdout), ...(compared ? { changes: compared.changes } : {}) };
}
