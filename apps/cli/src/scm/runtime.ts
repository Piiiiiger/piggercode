import { spawn } from 'child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import { isAbsolute, relative, sep } from 'path';
import path from 'node:path';
import { realpath } from 'node:fs/promises';

import { createScmCapabilities, type ScmWorkingSnapshot } from '@piggercode/protocol';

import type { FilesystemAccessPolicy } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import {
    authorizeFilesystemPath,
    resolveFilesystemTargetPath,
} from '@/rpc/handlers/fileSystem/accessPolicy/filesystemPathAuthorization';
import { validatePath } from '@/rpc/handlers/pathSecurity';
import { expandHomeDirPath } from '@/utils/path/expandHomeDirPath';

import { toRepoRootLiteralPathspec } from './backends/git/literalPathspec';
import { checkSharedFolderPath, isInSharedFolder } from '@/integrations/folderShare/sharedFolderHealth';

export type ScmExecResult = {
    success: boolean;
    stdout: string;
    stderr: string;
    exitCode: number;
    timedOut?: boolean;
    outputLimitExceeded?: boolean;
};

const DEFAULT_SCM_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

export type ScmFilesystemAccessPolicy = FilesystemAccessPolicy;

async function authorizeScmCwd(
    rawCwd: string,
    defaultDirectory: string,
    accessPolicy: ScmFilesystemAccessPolicy
): Promise<{ ok: true; cwd: string } | { ok: false; error: string }> {
    const validation = await authorizeFilesystemPath({
        targetPath: rawCwd,
        defaultDirectory,
        accessPolicy,
    });
    if (!validation.valid) {
        return { ok: false, error: validation.error || `Invalid path: ${rawCwd}` };
    }
    return { ok: true, cwd: validation.resolvedPath };
}

function resolveScmMaxOutputBytes(inputMaxOutputBytes: number | undefined): number {
    if (typeof inputMaxOutputBytes === 'number' && Number.isFinite(inputMaxOutputBytes) && inputMaxOutputBytes > 0) {
        return Math.floor(inputMaxOutputBytes);
    }

    const envValue = process.env.PIGGERCODE_SCM_MAX_OUTPUT_BYTES;
    if (!envValue) return DEFAULT_SCM_MAX_OUTPUT_BYTES;
    const parsed = Number(envValue);
    if (!Number.isFinite(parsed) || parsed <= 0) {
        return DEFAULT_SCM_MAX_OUTPUT_BYTES;
    }
    return Math.floor(parsed);
}

type ChildStdinLike = {
    writable?: boolean;
    destroyed?: boolean;
    once?: (event: 'error', listener: (error: unknown) => void) => void;
    write: (chunk: string) => void;
    end: () => void;
};

function writeChildStdin(childStdin: ChildStdinLike | null | undefined, stdin: string | undefined): void {
    if (!childStdin) return;
    childStdin.once?.('error', () => {
        // Best-effort: stdin can be closed if command exits early.
    });
    if (childStdin.destroyed) return;

    try {
        if (stdin !== undefined) {
            childStdin.write(stdin);
        }
    } catch {
        return;
    }

    if (childStdin.destroyed || childStdin.writable === false) return;
    try {
        childStdin.end();
    } catch {
        // Best-effort cleanup.
    }
}

/** The SCM commands of a read for a folder this computer shares (`runScmCommandsForSharedFolderRead`). */
const sharedFolderReadCommands = new AsyncLocalStorage<Readonly<{ signal: AbortSignal | undefined }>>();

const SCM_COMMAND_CANCELLED_MESSAGE = 'The source control command was cancelled: its caller stopped waiting.';

/**
 * Runs `run` with the SCM commands it starts confined as a read for a folder this computer shares is
 * (`scm.sharedFolder.read`). Patches name a submodule by its commits only: `diff.submodule=log` or `diff` would read
 * the submodule's own repository, which may lie outside the folder. Once `signal` aborts, a running command ends at
 * once and no other starts.
 */
export function runScmCommandsForSharedFolderRead<T>(signal: AbortSignal | undefined, run: () => Promise<T>): Promise<T> {
    return sharedFolderReadCommands.run({ signal }, run);
}

export async function runScmCommand(input: {
    bin: 'git' | 'sl';
    cwd: string;
    args: string[];
    timeoutMs?: number;
    stdin?: string;
    maxOutputBytes?: number;
    env?: Record<string, string | undefined>;
}): Promise<ScmExecResult> {
    // In a folder another computer shares here: only while it answers, and started outside it and pointed
    // at it (-C / --cwd). Started inside a folder whose connection hangs, the process would hold this one.
    const inSharedFolder = isInSharedFolder(input.cwd);
    if (inSharedFolder) {
        const shared = await checkSharedFolderPath(input.cwd);
        if (shared.problem) return { success: false, stdout: '', stderr: shared.problem, exitCode: -1 };
    }
    const sharedFolderRead = sharedFolderReadCommands.getStore();
    const globalArgs = input.bin === 'git' ? ['--no-optional-locks'] : [];
    if (input.bin === 'git' && sharedFolderRead) {
        globalArgs.push('-c', 'diff.submodule=short');
    }
    // Working-tree diffs can refresh the index even with --no-optional-locks.
    if (input.bin === 'git' && input.args[0] === 'diff') {
        globalArgs.push('-c', 'diff.autoRefreshIndex=false');
    }
    const args = inSharedFolder
        ? [...globalArgs, input.bin === 'git' ? '-C' : '--cwd', input.cwd, ...input.args]
        : [...globalArgs, ...input.args];
    const signal = sharedFolderRead?.signal;
    if (signal?.aborted) return { success: false, stdout: '', stderr: SCM_COMMAND_CANCELLED_MESSAGE, exitCode: -1 };
    return await new Promise((resolvePromise) => {
        const child = spawn(input.bin, args, {
            cwd: inSharedFolder ? '/' : input.cwd,
            env: input.env ? { ...process.env, ...input.env } : process.env,
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
        });

        let stdout = '';
        let stderr = '';
        let resolved = false;
        let timedOut = false;
        let outputLimitExceeded = false;
        let outputBytes = 0;
        const timeoutMs = input.timeoutMs ?? 15_000;
        const maxOutputBytes = resolveScmMaxOutputBytes(input.maxOutputBytes);

        // Ended before it is done: git with the processes it started (filters, hooks), which would otherwise run on.
        // The process-tree owner is loaded only then: it brings the logger, which this runner's imports never load
        // (the logger prunes logs and hooks the process's exit when it is first imported).
        const endEarly = () => {
            void import('@/agent/runtime/process/killProcessTree')
                .then(({ killProcessTree }) => killProcessTree(child))
                .catch(() => undefined);
        };

        const done = (result: ScmExecResult) => {
            if (resolved) return;
            resolved = true;
            signal?.removeEventListener('abort', cancel);
            resolvePromise(result);
        };

        const appendOutput = (channel: 'stdout' | 'stderr', chunk: Buffer) => {
            if (outputLimitExceeded) return;

            const remaining = maxOutputBytes - outputBytes;
            if (remaining <= 0) {
                outputLimitExceeded = true;
                stderr += `\nSCM command output limit exceeded (${maxOutputBytes} bytes)`;
                endEarly();
                return;
            }

            if (chunk.length > remaining) {
                const slice = chunk.subarray(0, remaining);
                if (channel === 'stdout') {
                    stdout += slice.toString();
                } else {
                    stderr += slice.toString();
                }
                outputBytes = maxOutputBytes;
                outputLimitExceeded = true;
                stderr += `\nSCM command output limit exceeded (${maxOutputBytes} bytes)`;
                endEarly();
                return;
            }

            if (channel === 'stdout') {
                stdout += chunk.toString();
            } else {
                stderr += chunk.toString();
            }
            outputBytes += chunk.length;
        };

        const timer = setTimeout(() => {
            timedOut = true;
            endEarly();
            // Answer now: a process a hung folder holds cannot end before that folder's connection does.
            done({ success: false, stdout, stderr, exitCode: -1, timedOut, outputLimitExceeded });
        }, timeoutMs);

        function cancel(): void {
            clearTimeout(timer);
            endEarly();
            done({ success: false, stdout, stderr: SCM_COMMAND_CANCELLED_MESSAGE, exitCode: -1, timedOut, outputLimitExceeded });
        }
        signal?.addEventListener('abort', cancel, { once: true });

        child.stdout.on('data', (chunk) => {
            appendOutput('stdout', Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });

        child.stderr.on('data', (chunk) => {
            appendOutput('stderr', Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });

        child.on('error', (error) => {
            clearTimeout(timer);
            done({
                success: false,
                stdout,
                stderr: error.message,
                exitCode: -1,
                timedOut,
                outputLimitExceeded,
            });
        });

        child.on('close', (exitCode) => {
            clearTimeout(timer);
            const code = typeof exitCode === 'number' ? exitCode : -1;
            done({
                success: code === 0 && !timedOut && !outputLimitExceeded,
                stdout,
                stderr,
                exitCode: code,
                timedOut,
                outputLimitExceeded,
            });
        });

        writeChildStdin(child.stdin, input.stdin);
    });
}

/** The place a call names: its `cwd` (`~` expanded), or the working directory when it names none. */
function scmPlaceOf(rawCwd: string | undefined, normalizedWorkingDirectory: string): string {
    if (!rawCwd) return normalizedWorkingDirectory;
    return rawCwd.trim().startsWith('~') ? resolveTildePath(rawCwd) : rawCwd;
}

export async function resolveCwd(
    rawCwd: string | undefined,
    workingDirectory: string,
    accessPolicy: ScmFilesystemAccessPolicy = { kind: 'osUser' }
): Promise<{ ok: true; cwd: string } | { ok: false; error: string }> {
    const normalizedWorkingDirectory = resolveTildePath(workingDirectory);
    return authorizeScmCwd(scmPlaceOf(rawCwd, normalizedWorkingDirectory), normalizedWorkingDirectory, accessPolicy);
}

/**
 * The place a call names as an absolute path, resolved as written against the working directory (`..` and `.`
 * resolved, no link followed): what `resolveCwd` gives under the OS user's own access, without touching the place.
 */
export function resolveScmTargetPath(rawCwd: string | undefined, workingDirectory: string): string | null {
    const normalizedWorkingDirectory = resolveTildePath(workingDirectory);
    const resolved = resolveFilesystemTargetPath({
        targetPath: scmPlaceOf(rawCwd, normalizedWorkingDirectory),
        defaultDirectory: normalizedWorkingDirectory,
    });
    return resolved.valid ? resolved.resolvedPath : null;
}

/** The key the app files a place's source control under: the working directory and the place. */
export function scmProjectKey(workingDirectory: string, cwd: string): string {
    return `${path.resolve(resolveTildePath(workingDirectory))}:${cwd}`;
}

export async function normalizePathspec(
    rawPath: string,
    cwd: string
): Promise<{ ok: true; pathspec: string } | { ok: false; error: string }> {
    const canonicalCwd = await realpath(path.resolve(cwd)).catch(() => path.resolve(cwd));

    const validation = await validatePath(rawPath, canonicalCwd);
    if (!validation.valid || !validation.resolvedPath) {
        return { ok: false, error: validation.error || `Invalid path: ${rawPath}` };
    }
    const rel = relative(canonicalCwd, validation.resolvedPath);
    if (rel === '' || rel === '.') {
        return { ok: true, pathspec: '.' };
    }
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
        return { ok: false, error: `Path outside working directory: ${rawPath}` };
    }
    return { ok: true, pathspec: rel.split(sep).join('/') };
}

export function normalizeRepoRootRelativePath(
    rawPath: string
): { ok: true; relativePath: string; pathspec: string } | { ok: false; error: string } {
    const requestedPath = String(rawPath ?? '');
    if (!requestedPath.trim()) {
        return { ok: false, error: 'Path cannot be empty' };
    }
    if (requestedPath.includes('\0')) {
        return { ok: false, error: 'Path contains null bytes' };
    }
    if (requestedPath.startsWith('-')) {
        return { ok: false, error: 'Path cannot start with "-"' };
    }
    if (requestedPath.startsWith(':')) {
        // Prevent injecting git pathspec magic like :(icase) or :(exclude)
        return { ok: false, error: 'Path contains unsupported syntax' };
    }
    if (isAbsolute(requestedPath)) {
        return { ok: false, error: 'Absolute paths are not supported' };
    }

    const normalized = requestedPath.split(sep).join('/').replace(/^\.\/+/, '').replace(/^\/+/, '');
    const parts = normalized.split('/');
    if (parts.some((part) => part === '..')) {
        return { ok: false, error: `Path contains unsupported ".." segment: ${rawPath}` };
    }
    if (!normalized || normalized === '.') {
        return { ok: true, relativePath: '.', pathspec: toRepoRootLiteralPathspec('.') };
    }
    return { ok: true, relativePath: normalized, pathspec: toRepoRootLiteralPathspec(normalized) };
}

// The UI sends repo-root-relative paths (from status snapshots), but sessions can run from subdirectories.
// Use git pathspec magic to anchor the path to the repository top-level so diffs work from any cwd.
export function normalizeRepoRootPathspec(rawPath: string): { ok: true; pathspec: string } | { ok: false; error: string } {
    const normalized = normalizeRepoRootRelativePath(rawPath);
    if (!normalized.ok) return normalized;
    return { ok: true, pathspec: normalized.pathspec };
}

const SAFE_COMMIT_REF_REGEX = /^(?:[0-9a-fA-F]{7,64}|[A-Za-z0-9._/-]+)$/;

export function normalizeCommitRef(rawCommit: string): { ok: true; commit: string } | { ok: false; error: string } {
    const commit = rawCommit.trim();
    if (!commit) {
        return { ok: false, error: 'Commit reference cannot be empty' };
    }
    if (/\s/.test(commit)) {
        return { ok: false, error: 'Commit reference must not contain whitespace' };
    }
    if (commit.startsWith('-')) {
        return { ok: false, error: 'Commit reference cannot start with "-"' };
    }
    if (commit.startsWith('.') || commit.startsWith('/')) {
        return { ok: false, error: 'Commit reference contains unsupported syntax' };
    }
    if (commit.includes('..') || commit.includes('@{') || commit.includes(':')) {
        return { ok: false, error: 'Commit reference contains unsupported syntax' };
    }
    if (!SAFE_COMMIT_REF_REGEX.test(commit)) {
        return { ok: false, error: 'Commit reference contains invalid characters' };
    }
    return { ok: true, commit };
}

export function createNonRepositorySnapshot(input: {
    projectKey: string;
    fetchedAt: number;
}): ScmWorkingSnapshot {
    return {
        projectKey: input.projectKey,
        fetchedAt: input.fetchedAt,
        repo: {
            isRepo: false,
            rootPath: null,
            backendId: null,
            mode: null,
            worktrees: [],
            remotes: [],
        },
        capabilities: createScmCapabilities({
            writeRepositoryInit: true,
        }),
        branch: {
            head: null,
            upstream: null,
            ahead: 0,
            behind: 0,
            detached: false,
        },
        stashCount: 0,
        operationState: null,
        hasConflicts: false,
        entries: [],
        totals: {
            includedFiles: 0,
            pendingFiles: 0,
            untrackedFiles: 0,
            includedAdded: 0,
            includedRemoved: 0,
            pendingAdded: 0,
            pendingRemoved: 0,
        },
    };
}

export function resolveTildePath(inputPath: string): string {
    return expandHomeDirPath(inputPath);
}
