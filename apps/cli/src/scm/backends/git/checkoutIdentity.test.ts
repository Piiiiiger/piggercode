import { execFile as execFileCallback } from 'node:child_process';
import { chmod, cp, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { describe, expect, it } from 'vitest';

import { findMainCheckoutOfWorktree, inspectGitCheckoutIdentity } from './checkoutIdentity';

const execFile = promisify(execFileCallback);

async function makeTempDir(prefix: string): Promise<string> {
    return await mkdtemp(join(tmpdir(), prefix));
}

async function runGit(cwd: string, args: readonly string[]): Promise<string> {
    const { stdout } = await execFile('git', [...args], { cwd });
    return stdout.trim();
}

async function configureGitRepo(cwd: string): Promise<void> {
    await runGit(cwd, ['config', 'user.email', 'test@example.com']);
    await runGit(cwd, ['config', 'user.name', 'PiggerCode Test']);
}

async function resolveGitBinaryPath(): Promise<string> {
    const { stdout } = await execFile('which', ['git']);
    return stdout.trim();
}

describe('inspectGitCheckoutIdentity', () => {
    it('returns the checkout branch, head revision, and git admin paths for an attached checkout', async () => {
        const repoRoot = await makeTempDir('git-checkout-identity-attached-');

        try {
            await runGit(repoRoot, ['init']);
            await configureGitRepo(repoRoot);
            await runGit(repoRoot, ['branch', '-M', 'main']);
            await writeFile(join(repoRoot, 'README.md'), 'hello\n', 'utf8');
            await runGit(repoRoot, ['add', 'README.md']);
            await runGit(repoRoot, ['commit', '-m', 'initial']);

            const headRevision = await runGit(repoRoot, ['rev-parse', 'HEAD']);
            const gitDirPath = await runGit(repoRoot, ['rev-parse', '--path-format=absolute', '--git-dir']);
            const commonDirPath = await runGit(repoRoot, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
            const worktreePath = await runGit(repoRoot, ['rev-parse', '--path-format=absolute', '--show-toplevel']);

            await expect(inspectGitCheckoutIdentity({ cwd: repoRoot })).resolves.toEqual({
                branchName: 'main',
                headRevision,
                gitDirPath,
                commonDirPath,
                worktreePath,
                registeredWorktreePath: worktreePath,
            });
        } finally {
            await rm(repoRoot, { recursive: true, force: true });
        }
    });

    it('returns a detached checkout identity without a branch name', async () => {
        const repoRoot = await makeTempDir('git-checkout-identity-detached-');

        try {
            await runGit(repoRoot, ['init']);
            await configureGitRepo(repoRoot);
            await runGit(repoRoot, ['branch', '-M', 'main']);
            await writeFile(join(repoRoot, 'README.md'), 'hello\n', 'utf8');
            await runGit(repoRoot, ['add', 'README.md']);
            await runGit(repoRoot, ['commit', '-m', 'initial']);

            const headRevision = await runGit(repoRoot, ['rev-parse', 'HEAD']);
            await runGit(repoRoot, ['checkout', headRevision]);
            const worktreePath = await runGit(repoRoot, ['rev-parse', '--path-format=absolute', '--show-toplevel']);

            await expect(inspectGitCheckoutIdentity({ cwd: repoRoot })).resolves.toEqual(
                expect.objectContaining({
                    branchName: null,
                    headRevision,
                    worktreePath,
                    registeredWorktreePath: worktreePath,
                })
            );
        } finally {
            await rm(repoRoot, { recursive: true, force: true });
        }
    });

    it('returns null when the cwd is not a git checkout', async () => {
        const repoRoot = await makeTempDir('git-checkout-identity-missing-');

        try {
            await expect(inspectGitCheckoutIdentity({ cwd: repoRoot })).resolves.toBeNull();
        } finally {
            await rm(repoRoot, { recursive: true, force: true });
        }
    });

    it('returns an unborn branch identity even before the first commit exists', async () => {
        const repoRoot = await makeTempDir('git-checkout-identity-unborn-');

        try {
            await runGit(repoRoot, ['init']);
            await runGit(repoRoot, ['branch', '-M', 'main']);
            await runGit(repoRoot, ['checkout', '-B', 'feature']);

            const gitDirPath = await runGit(repoRoot, ['rev-parse', '--path-format=absolute', '--git-dir']);
            const commonDirPath = await runGit(repoRoot, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
            const worktreePath = await runGit(repoRoot, ['rev-parse', '--path-format=absolute', '--show-toplevel']);

            await expect(inspectGitCheckoutIdentity({ cwd: repoRoot })).resolves.toEqual({
                branchName: 'feature',
                headRevision: null,
                gitDirPath,
                commonDirPath,
                worktreePath,
                registeredWorktreePath: worktreePath,
            });
        } finally {
            await rm(repoRoot, { recursive: true, force: true });
        }
    });

    it('returns linked worktree paths for a linked worktree checkout identity', async () => {
        const repoRoot = await makeTempDir('git-checkout-identity-linked-repo-');
        const worktreeRoot = await makeTempDir('git-checkout-identity-linked-worktree-');

        try {
            await runGit(repoRoot, ['init']);
            await configureGitRepo(repoRoot);
            await runGit(repoRoot, ['branch', '-M', 'main']);
            await writeFile(join(repoRoot, 'README.md'), 'hello\n', 'utf8');
            await runGit(repoRoot, ['add', 'README.md']);
            await runGit(repoRoot, ['commit', '-m', 'initial']);
            await runGit(repoRoot, ['branch', 'feature']);
            await runGit(repoRoot, ['worktree', 'add', worktreeRoot, 'feature']);

            const headRevision = await runGit(worktreeRoot, ['rev-parse', 'HEAD']);
            const gitDirPath = await runGit(worktreeRoot, ['rev-parse', '--path-format=absolute', '--git-dir']);
            const commonDirPath = await runGit(worktreeRoot, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
            const worktreePath = await runGit(worktreeRoot, ['rev-parse', '--path-format=absolute', '--show-toplevel']);

            await expect(inspectGitCheckoutIdentity({ cwd: worktreeRoot })).resolves.toEqual({
                branchName: 'feature',
                headRevision,
                gitDirPath,
                commonDirPath,
                worktreePath,
                registeredWorktreePath: worktreePath,
            });
        } finally {
            await rm(repoRoot, { recursive: true, force: true });
            await rm(worktreeRoot, { recursive: true, force: true });
        }
    });

    it('falls back when git does not support path-format absolute reporting', async () => {
        const repoRoot = await makeTempDir('git-checkout-identity-path-fallback-');
        const wrapperRoot = await makeTempDir('git-checkout-identity-path-wrapper-');
        const originalPath = process.env.PATH;

        try {
            await runGit(repoRoot, ['init']);
            await configureGitRepo(repoRoot);
            await runGit(repoRoot, ['branch', '-M', 'main']);
            await writeFile(join(repoRoot, 'README.md'), 'hello\n', 'utf8');
            await runGit(repoRoot, ['add', 'README.md']);
            await runGit(repoRoot, ['commit', '-m', 'initial']);

            const headRevision = await runGit(repoRoot, ['rev-parse', 'HEAD']);
            const fallbackWorktreePath = await runGit(repoRoot, ['rev-parse', '--show-toplevel']);
            const gitBinaryPath = await resolveGitBinaryPath();
            const wrapperPath = join(wrapperRoot, 'git');
            await writeFile(
                wrapperPath,
                `#!/bin/sh
if [ "$1" = "rev-parse" ] && [ "$2" = "--path-format=absolute" ]; then
    echo "fatal: unknown option: --path-format=absolute" >&2
    exit 129
fi
exec "${gitBinaryPath}" "$@"
`,
                'utf8'
            );
            await chmod(wrapperPath, 0o755);
            process.env.PATH = `${wrapperRoot}:${originalPath ?? ''}`;

            await expect(inspectGitCheckoutIdentity({ cwd: repoRoot })).resolves.toEqual({
                branchName: 'main',
                headRevision,
                gitDirPath: join(repoRoot, '.git'),
                commonDirPath: join(repoRoot, '.git'),
                worktreePath: fallbackWorktreePath,
                registeredWorktreePath: fallbackWorktreePath,
            });
        } finally {
            process.env.PATH = originalPath;
            await rm(repoRoot, { recursive: true, force: true });
            await rm(wrapperRoot, { recursive: true, force: true });
        }
    });
});

describe('findMainCheckoutOfWorktree', () => {
    async function withWorktree(run: (paths: Readonly<{
        root: string;
        repository: string;
        worktree: string;
        registration: string;
    }>) => Promise<void>, options: Readonly<{ bare?: boolean }> = {}): Promise<void> {
        const root = await realpath(await makeTempDir('git-main-checkout-'));
        const repository = join(root, 'repository');
        const worktree = join(root, 'worktree');
        try {
            await mkdir(repository);
            await runGit(repository, ['init', '-b', 'main']);
            await configureGitRepo(repository);
            await runGit(repository, ['commit', '--allow-empty', '-m', 'initial']);
            const owner = options.bare ? join(root, 'bare.git') : repository;
            if (options.bare) await runGit(root, ['clone', '--bare', repository, owner]);
            await runGit(owner, ['worktree', 'add', '-b', 'feature', worktree]);
            await run({
                root,
                repository,
                worktree,
                registration: join(options.bare ? owner : join(repository, '.git'), 'worktrees', 'worktree'),
            });
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    }

    it('finds the checkout whose repository keeps the worktree', async () => {
        await withWorktree(async ({ root, repository, worktree }) => {
            await expect(findMainCheckoutOfWorktree(worktree)).resolves.toBe(repository);

            // Reached through a link, it is still the folder the repository has registered.
            await symlink(worktree, join(root, 'link'));
            await expect(findMainCheckoutOfWorktree(join(root, 'link'))).resolves.toBe(repository);
        });
    });

    it('finds none for a checkout of its own, a folder without one and a worktree of a bare repository', async () => {
        await withWorktree(async ({ root, repository }) => {
            await expect(findMainCheckoutOfWorktree(repository)).resolves.toBeNull();
            await expect(findMainCheckoutOfWorktree(root)).resolves.toBeNull();
        });
        await withWorktree(async ({ worktree }) => {
            await expect(findMainCheckoutOfWorktree(worktree)).resolves.toBeNull();
        }, { bare: true });
    });

    it('does not take the word of a folder that only claims to belong to a repository', async () => {
        await withWorktree(async ({ root, repository, worktree }) => {
            const copy = join(root, 'copied-pointer');
            await mkdir(copy);
            await cp(join(worktree, '.git'), join(copy, '.git'));
            await expect(findMainCheckoutOfWorktree(copy)).resolves.toBeNull();

            const linked = join(root, 'linked-pointer');
            await mkdir(linked);
            await symlink(join(worktree, '.git'), join(linked, '.git'));
            await expect(findMainCheckoutOfWorktree(linked)).resolves.toBeNull();

            const own = join(root, 'own-data');
            await mkdir(join(own, 'data'), { recursive: true });
            await writeFile(join(own, '.git'), `gitdir: ${join(own, 'data')}\n`);
            await writeFile(join(own, 'data', 'commondir'), `${join(repository, '.git')}\n`);
            await writeFile(join(own, 'data', 'gitdir'), `${join(own, '.git')}\n`);
            await expect(findMainCheckoutOfWorktree(own)).resolves.toBeNull();
        });
    });

    it('needs the registration to name this very folder', async () => {
        await withWorktree(async ({ root, worktree, registration }) => {
            for (const registered of ['\n', `${join(root, 'elsewhere', '.git')}\n`, `${join(worktree, 'other')}\n`]) {
                await writeFile(join(registration, 'gitdir'), registered);
                await expect(findMainCheckoutOfWorktree(worktree)).resolves.toBeNull();
            }
            await rm(join(registration, 'gitdir'));
            await expect(findMainCheckoutOfWorktree(worktree)).resolves.toBeNull();
        });
    });
});
