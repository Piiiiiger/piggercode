import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { SCM_OPERATION_ERROR_CODES, type ScmFileChange, type ScmLogListRequest, type ScmLogListResponse } from '@piggercode/protocol';
import { RPC_METHODS } from '@piggercode/protocol/rpc';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createTestRpcManager } from './testRpcHarness';

const folders: string[] = [];

afterEach(() => {
    vi.unstubAllEnvs();
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function newRepository() {
    const root = mkdtempSync(join(tmpdir(), 'piggercode-scm-since-'));
    folders.push(root);
    const gitAt = (day: number, ...args: string[]): string => {
        const date = `2026-01-${String(day).padStart(2, '0')}T12:00:00Z`;
        return execFileSync('git', args, {
            cwd: root,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
            env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
        }).trim();
    };
    const git = (...args: string[]): string => gitAt(1, ...args);
    git('init', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test User');

    const write = (path: string, text = `${path}\n`): void => {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
    };
    return {
        root,
        git,
        write,
        move: (from: string, to: string): void => {
            mkdirSync(dirname(join(root, to)), { recursive: true });
            renameSync(join(root, from), join(root, to));
        },
        remove: (path: string): void => rmSync(join(root, path), { recursive: true }),
        commit: (subject: string, day = 1): string => {
            gitAt(day, 'add', '-A');
            gitAt(day, 'commit', '-m', subject);
            return git('rev-parse', 'HEAD');
        },
        since: async (since: string | null, cwd = '.'): Promise<ScmLogListResponse> => (
            await createTestRpcManager({ workingDirectory: root })
                .call<ScmLogListResponse, ScmLogListRequest>(RPC_METHODS.SCM_LOG_LIST, { cwd, since })
        ),
    };
}

const says = (changes: ReadonlyArray<ScmFileChange> | null | undefined): string[] | null | undefined => (
    changes && changes.map(({ kind, path }) => `${kind} ${path}`).sort()
);
const subjects = (answer: ScmLogListResponse): string[] | undefined => answer.entries?.map((entry) => entry.subject);

describe('what has changed since a commit', () => {
    it('says what became of the files, committed or not', async () => {
        const repo = newRepository();
        repo.write('.gitignore', 'ignored/\n');
        repo.write('changed.txt');
        repo.write('deleted.txt');
        repo.write('here/moved.txt');
        const before = repo.commit('before');
        repo.write('changed.txt', 'other\n');
        repo.write('new.txt');
        repo.remove('deleted.txt');
        repo.move('here/moved.txt', 'there/moved.txt');
        const head = repo.commit('after');
        repo.write('new.txt', 'other\n');
        repo.write('with space/ß 新.txt');
        repo.write('staged.txt');
        repo.git('add', 'staged.txt');
        repo.write('ignored/build.txt');
        repo.remove('there/moved.txt');

        const answer = await repo.since(before);

        expect(answer).toMatchObject({ success: true, changes: { head } });
        expect(says(answer.changes?.committed)).toEqual([
            'added new.txt', 'added there/moved.txt', 'deleted deleted.txt', 'deleted here/moved.txt', 'modified changed.txt',
        ]);
        expect(says(answer.changes?.uncommitted)).toEqual([
            'added staged.txt', 'added with space/ß 新.txt', 'deleted there/moved.txt', 'modified new.txt',
        ]);
        expect(subjects(answer)).toEqual(['after']);
    });

    it('finds what a merged branch brought, also from commits older than the one asked about', async () => {
        const repo = newRepository();
        repo.write('base.txt');
        repo.commit('base', 1);
        repo.git('checkout', '-b', 'side');
        repo.write('side.txt');
        repo.commit('side', 2);
        repo.git('checkout', 'main');
        repo.write('main.txt');
        const before = repo.commit('main', 9);
        repo.git('merge', '--no-ff', 'side', '-m', 'merge side');

        const answer = await repo.since(before);

        expect(says(answer.changes?.committed)).toEqual(['added side.txt']);
        expect(subjects(answer)).toContain('side');
        expect(subjects(answer)).not.toContain('main');
    });

    it('compares with a commit that was amended, and says so when the repository no longer has it', async () => {
        const repo = newRepository();
        repo.write('first.txt');
        repo.commit('first');
        repo.write('draft.txt');
        const draft = repo.commit('draft');
        repo.move('draft.txt', 'final.txt');
        repo.git('add', '-A');
        repo.git('commit', '--amend', '-m', 'final');

        expect(says((await repo.since(draft)).changes?.committed)).toEqual(['added final.txt', 'deleted draft.txt']);

        repo.git('reflog', 'expire', '--expire=now', '--all');
        repo.git('gc', '--prune=now', '--quiet');
        expect(await repo.since(draft)).toEqual({
            success: true,
            entries: [],
            changes: { head: repo.git('rev-parse', 'HEAD'), committed: null, uncommitted: [] },
        });
    });

    it('sees only the folder it is asked about, with paths from there', async () => {
        const repo = newRepository();
        repo.write('app/here.txt');
        const before = repo.commit('before');
        repo.write('here.txt');
        repo.write('other/new.txt');
        repo.commit('elsewhere');
        repo.write('other/loose.txt');

        expect(await repo.since(before, 'app')).toMatchObject({ success: true, entries: [], changes: { committed: [], uncommitted: [] } });

        repo.write('app/new.txt');
        repo.commit('in the app');
        repo.write('app/deep/loose.txt');
        const answer = await repo.since(before, 'app');
        expect(says(answer.changes?.committed)).toEqual(['added new.txt']);
        expect(says(answer.changes?.uncommitted)).toEqual(['added deep/loose.txt']);
        expect(subjects(answer)).toEqual(['in the app']);
    });

    it('answers for a repository before and after its first commit', async () => {
        const repo = newRepository();
        repo.write('staged.txt');
        repo.git('add', 'staged.txt');
        repo.write('loose.txt');

        const unborn = await repo.since('HEAD');
        expect(unborn).toMatchObject({ success: true, entries: [], changes: { head: null, committed: null } });
        expect(says(unborn.changes?.uncommitted)).toEqual(['added loose.txt', 'added staged.txt']);
        expect((await repo.since(null)).changes?.committed).toEqual([]);

        const head = repo.commit('first');
        const first = await repo.since(null);
        expect(first).toMatchObject({ success: true, changes: { head, uncommitted: [] } });
        expect(says(first.changes?.committed)).toEqual(['added loose.txt', 'added staged.txt']);
        expect(subjects(first)).toEqual(['first']);
    });

    it('takes a file Git was told to forget for one that is still there', async () => {
        const repo = newRepository();
        repo.write('kept.txt');
        const before = repo.commit('before');
        repo.git('rm', '--cached', '--quiet', 'kept.txt');

        expect(says((await repo.since(before)).changes?.uncommitted)).toEqual(['modified kept.txt']);
    });

    it('leaves the comparison out when there is too much to list', async () => {
        const repo = newRepository();
        repo.write('before.txt');
        const before = repo.commit('before');
        for (let n = 0; n < 100; n += 1) repo.write(`${'long '.repeat(8)}${n}.txt`);
        vi.stubEnv('PIGGERCODE_SCM_MAX_OUTPUT_BYTES', '2000');

        const answer = await repo.since(before);

        expect(answer.success).toBe(true);
        expect(answer).not.toHaveProperty('changes');
    });

    it('answers without a comparison when none is asked for, and refuses what is no commit', async () => {
        const repo = newRepository();
        repo.write('a.txt');
        repo.commit('only');
        const { call } = createTestRpcManager({ workingDirectory: repo.root });

        const plain = await call<ScmLogListResponse, ScmLogListRequest>(RPC_METHODS.SCM_LOG_LIST, { cwd: '.' });
        expect(subjects(plain)).toEqual(['only']);
        expect(plain).not.toHaveProperty('changes');
        expect(await repo.since('--output=x')).toMatchObject({ success: false, errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST });
    });
});
