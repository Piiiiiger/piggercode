import { lstat, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';

import { runScmCommand } from '../../runtime';
import { buildScmNonInteractiveEnv } from '../shared/nonInteractiveEnv';

export type GitCheckoutIdentity = Readonly<{
    branchName: string | null;
    headRevision: string | null;
    gitDirPath: string;
    commonDirPath: string;
    worktreePath: string;
    registeredWorktreePath: string;
}>;

export function isGitLinkedWorktreeIdentity(identity: GitCheckoutIdentity): boolean {
    return identity.gitDirPath !== identity.commonDirPath;
}

async function readGitValue(cwd: string, args: string[]): Promise<string | null> {
    const result = await runScmCommand({
        bin: 'git',
        cwd,
        args,
        timeoutMs: 10_000,
        env: buildScmNonInteractiveEnv(),
    });
    if (!result.success) {
        return null;
    }

    const value = result.stdout.trim();
    return value.length > 0 ? value : null;
}

async function readGitAbsolutePathValue(input: Readonly<{
    cwd: string;
    pathArgs: string[];
}>): Promise<string | null> {
    const absoluteValue = await readGitValue(input.cwd, ['rev-parse', '--path-format=absolute', ...input.pathArgs]);
    if (absoluteValue) {
        return absoluteValue;
    }

    const fallbackValue = await readGitValue(input.cwd, ['rev-parse', ...input.pathArgs]);
    if (!fallbackValue) {
        return null;
    }

    return isAbsolute(fallbackValue) ? fallbackValue : resolve(input.cwd, fallbackValue);
}

async function readRegisteredWorktreePath(input: Readonly<{
    gitDirPath: string;
    commonDirPath: string;
    worktreePath: string;
}>): Promise<string> {
    if (input.gitDirPath === input.commonDirPath) {
        return input.worktreePath;
    }

    try {
        const rawGitFilePath = (await readFile(join(input.gitDirPath, 'gitdir'), 'utf8')).trim();
        if (!rawGitFilePath) {
            return input.worktreePath;
        }

        const gitFilePath = isAbsolute(rawGitFilePath)
            ? rawGitFilePath
            : resolve(input.gitDirPath, rawGitFilePath);
        return dirname(gitFilePath);
    } catch {
        return input.worktreePath;
    }
}

function resolveGitAdminPath(cwd: string, rawGitFileContents: string): string | null {
    const gitdirPrefix = 'gitdir:';
    if (!rawGitFileContents.startsWith(gitdirPrefix)) {
        return null;
    }

    const gitDirValue = rawGitFileContents.slice(gitdirPrefix.length).trim();
    if (!gitDirValue) {
        return null;
    }

    return isAbsolute(gitDirValue) ? gitDirValue : resolve(cwd, gitDirValue);
}

async function inspectGitCheckoutIdentityFromAdminFiles(cwd: string): Promise<GitCheckoutIdentity | null> {
    try {
        const gitFileContents = await readFile(join(cwd, '.git'), 'utf8');
        const gitDirPath = resolveGitAdminPath(cwd, gitFileContents.trim());
        if (!gitDirPath) {
            return null;
        }

        const commonDirValue = (await readFile(join(gitDirPath, 'commondir'), 'utf8')).trim();
        const commonDirPath = commonDirValue
            ? (isAbsolute(commonDirValue) ? commonDirValue : resolve(gitDirPath, commonDirValue))
            : gitDirPath;
        const headValue = (await readFile(join(gitDirPath, 'HEAD'), 'utf8')).trim();
        const branchName = headValue.startsWith('ref: refs/heads/')
            ? headValue.slice('ref: refs/heads/'.length)
            : null;
        const headRevision = branchName
            ? (await readFile(join(commonDirPath, 'refs', 'heads', branchName), 'utf8')).trim() || null
            : /^[0-9a-f]{40}$/i.test(headValue)
                ? headValue
                : null;
        const registeredWorktreePath = await readRegisteredWorktreePath({
            gitDirPath,
            commonDirPath,
            worktreePath: cwd,
        });

        return {
            branchName,
            headRevision,
            gitDirPath,
            commonDirPath,
            worktreePath: cwd,
            registeredWorktreePath,
        };
    } catch {
        return null;
    }
}

/** The checkout a folder lies in: the nearest folder upwards that has a `.git`. */
export async function findCheckoutRoot(folder: string): Promise<string | null> {
    if (await lstat(join(folder, '.git')).then(() => true, () => false)) return folder;
    const parent = dirname(folder);
    return parent === folder ? null : await findCheckoutRoot(parent);
}

/**
 * The checkout whose repository keeps this linked worktree (where it really is), or null unless both sides say so. The
 * folder alone can claim any repository: its `.git` is a plain file that may name another one's data. So those data
 * have to lie among the repository's own worktrees and to name this very folder.
 */
export async function findMainCheckoutOfWorktree(worktreePath: string): Promise<string | null> {
    try {
        const pointerPath = join(worktreePath, '.git');
        if (!(await lstat(pointerPath)).isFile()) return null;
        const gitDirPath = resolveGitAdminPath(worktreePath, (await readFile(pointerPath, 'utf8')).trim());
        if (!gitDirPath) return null;
        const commonDirPath = resolve(gitDirPath, (await readFile(join(gitDirPath, 'commondir'), 'utf8')).trim());
        const registeredPointer = resolve(gitDirPath, (await readFile(join(gitDirPath, 'gitdir'), 'utf8')).trim());
        const [realGitDir, realCommonDir] = await Promise.all([realpath(gitDirPath), realpath(commonDirPath)]);
        const keptByRepository = basename(realCommonDir) === '.git' && dirname(realGitDir) === join(realCommonDir, 'worktrees');
        const namesThisFolder = basename(registeredPointer) === '.git'
            && await realpath(dirname(registeredPointer)) === await realpath(worktreePath);
        return keptByRepository && namesThisFolder ? dirname(realCommonDir) : null;
    } catch {
        return null;
    }
}

export async function inspectGitCheckoutIdentity(params: Readonly<{
    cwd: string;
}>): Promise<GitCheckoutIdentity | null> {
    const [headRevision, rawBranchName, gitDirPath, commonDirPath, worktreePath] = await Promise.all([
        readGitValue(params.cwd, ['rev-parse', '--verify', 'HEAD']),
        readGitValue(params.cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']),
        readGitAbsolutePathValue({ cwd: params.cwd, pathArgs: ['--git-dir'] }),
        readGitAbsolutePathValue({ cwd: params.cwd, pathArgs: ['--git-common-dir'] }),
        readGitAbsolutePathValue({ cwd: params.cwd, pathArgs: ['--show-toplevel'] }),
    ]);

    if (!gitDirPath || !commonDirPath || !worktreePath) {
        return await inspectGitCheckoutIdentityFromAdminFiles(params.cwd);
    }

    const registeredWorktreePath = await readRegisteredWorktreePath({
        gitDirPath,
        commonDirPath,
        worktreePath,
    });

    return {
        branchName: rawBranchName,
        headRevision,
        gitDirPath,
        commonDirPath,
        worktreePath,
        registeredWorktreePath,
    };
}
