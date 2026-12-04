import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { runScmCommand, runScmCommandsForSharedFolderRead } from './runtime';

function initRepo(cwd: string): void {
    execFileSync('git', ['init'], { cwd, stdio: 'pipe' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd, stdio: 'pipe' });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd, stdio: 'pipe' });
    writeFileSync(join(cwd, 'a.txt'), 'a\n');
    execFileSync('git', ['add', 'a.txt'], { cwd, stdio: 'pipe' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd, stdio: 'pipe' });
}

describe('runScmCommand output limits', () => {
    it('fails deterministically when command output exceeds configured limit', async () => {
        const workspace = mkdtempSync(join(tmpdir(), 'happier-scm-runtime-limit-'));
        initRepo(workspace);

        const result = await runScmCommand({
            bin: 'git',
            cwd: workspace,
            args: ['rev-parse', 'HEAD'],
            timeoutMs: 5000,
            maxOutputBytes: 8,
        });

        expect(result.success).toBe(false);
        expect(result.outputLimitExceeded).toBe(true);
        expect(result.stderr.toLowerCase()).toContain('output limit');
    });

    it('succeeds when output remains within configured limit', async () => {
        const workspace = mkdtempSync(join(tmpdir(), 'happier-scm-runtime-ok-'));
        initRepo(workspace);

        const result = await runScmCommand({
            bin: 'git',
            cwd: workspace,
            args: ['rev-parse', '--is-inside-work-tree'],
            timeoutMs: 5000,
            maxOutputBytes: 1024,
        });

        expect(result.success).toBe(true);
        expect(result.outputLimitExceeded).not.toBe(true);
        expect(result.stdout.trim()).toBe('true');
    });
});

describe('runScmCommand cancellation', () => {
    it('ends the commands a call starts once its signal aborts: the running one at once, and starts no other', async () => {
        const workspace = mkdtempSync(join(tmpdir(), 'happier-scm-runtime-cancel-'));
        const marker = join(workspace, 'started-after-cancel');
        const cancel = new AbortController();

        const startedAtMs = Date.now();
        const results = await runScmCommandsForSharedFolderRead(cancel.signal, async () => {
            const running = runScmCommand({ bin: 'git', cwd: workspace, args: ['-c', 'alias.wait=!sleep 10', 'wait'] });
            setTimeout(() => cancel.abort(), 100);
            const first = await running;
            const second = await runScmCommand({ bin: 'git', cwd: workspace, args: ['-c', `alias.mark=!touch '${marker}'`, 'mark'] });
            return { first, second };
        });

        expect(Date.now() - startedAtMs).toBeLessThan(3_000);
        expect(results.first.success).toBe(false);
        expect(results.second.success).toBe(false);
        expect(existsSync(marker)).toBe(false);
    }, 20_000);
});

/** Whether the process `pid` still runs: there, and not a zombie (ended, until whoever adopted it reaps it). */
function isRunning(pid: number): boolean {
    try {
        process.kill(pid, 0);
    } catch {
        return false;
    }
    const state = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim();
    return state !== '' && !state.startsWith('Z');
}

/** The pid a helper wrote to `file`, when it wrote one. */
function readPid(file: string): number | undefined {
    const pid = existsSync(file) ? Number(readFileSync(file, 'utf8').trim()) : Number.NaN;
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
}

describe('runScmCommand ending a command before it is done', () => {
    /** A command whose git starts a process (as a filter or a hook would) that writes its pid, prints, and runs 10 s. */
    const startsAHelper = (pidFile: string) => ['-c', `alias.helper=!echo $$ > '${pidFile}' && echo 0123456789abcdef && exec sleep 10`, 'helper'];
    const workspaces: string[] = [];
    const newWorkspace = () => {
        const workspace = mkdtempSync(join(tmpdir(), 'happier-scm-runtime-end-'));
        workspaces.push(workspace);
        return workspace;
    };
    afterEach(() => {
        // Also after a failed expectation, which would otherwise leave a helper to run out its 10 s.
        for (const workspace of workspaces.splice(0)) {
            const helperPid = readPid(join(workspace, 'helper.pid'));
            if (helperPid !== undefined && isRunning(helperPid)) process.kill(helperPid, 'SIGKILL');
            rmSync(workspace, { recursive: true, force: true });
        }
    });

    it.each([
        ['it runs out of time', { timeoutMs: 2_000 }],
        ['its output passes the limit', { maxOutputBytes: 8 }],
    ])('ends the processes its git started when %s', async (_label, limits) => {
        const workspace = newWorkspace();
        const pidFile = join(workspace, 'helper.pid');

        const startedAtMs = Date.now();
        const result = await runScmCommand({ bin: 'git', cwd: workspace, args: startsAHelper(pidFile), ...limits });

        expect(result.success).toBe(false);
        expect(Date.now() - startedAtMs).toBeLessThan(5_000);
        const helperPid = Number(readFileSync(pidFile, 'utf8').trim());
        await vi.waitFor(() => expect(isRunning(helperPid)).toBe(false), { timeout: 3_000, interval: 20 });
    }, 20_000);

    it('answers at its output limit at once, as that limit, while a process that ignores SIGTERM is still being ended', async () => {
        const workspace = newWorkspace();
        const pidFile = join(workspace, 'helper.pid');
        // A helper that ignores SIGTERM prints past the limit, then waits 10 s: ending it takes the process-tree
        // owner's grace (1 s) before SIGKILL, and the command's time runs out in that grace.
        const overflows = ['-c', `alias.overflow=!trap '' TERM; echo $$ > '${pidFile}'; printf '%0200d' 0; exec sleep 10`, 'overflow'];

        const result = await runScmCommand({ bin: 'git', cwd: workspace, args: overflows, timeoutMs: 500, maxOutputBytes: 64 });

        expect(result).toMatchObject({ success: false, outputLimitExceeded: true, timedOut: false });
        const helperPid = Number(readFileSync(pidFile, 'utf8').trim());
        expect(isRunning(helperPid)).toBe(true);
        await vi.waitFor(() => expect(isRunning(helperPid)).toBe(false), { timeout: 4_000, interval: 20 });
    }, 20_000);
});
