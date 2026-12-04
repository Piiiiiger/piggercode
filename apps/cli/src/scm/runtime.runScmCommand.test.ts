import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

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

/** Whether the process `pid` is still there. */
function isRunning(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

describe('runScmCommand ending a command before it is done', () => {
    /** A command whose git starts a process (as a filter or a hook would) that writes its pid, prints, and runs 10 s. */
    const startsAHelper = (pidFile: string) => ['-c', `alias.helper=!echo $$ > '${pidFile}' && echo 0123456789abcdef && exec sleep 10`, 'helper'];

    it.each([
        ['it runs out of time', { timeoutMs: 2_000 }],
        ['its output passes the limit', { maxOutputBytes: 8 }],
    ])('ends the processes its git started when %s', async (_label, limits) => {
        const workspace = mkdtempSync(join(tmpdir(), 'happier-scm-runtime-end-'));
        const pidFile = join(workspace, 'helper.pid');

        const startedAtMs = Date.now();
        const result = await runScmCommand({ bin: 'git', cwd: workspace, args: startsAHelper(pidFile), ...limits });

        expect(result.success).toBe(false);
        expect(Date.now() - startedAtMs).toBeLessThan(5_000);
        const helperPid = Number(readFileSync(pidFile, 'utf8').trim());
        await vi.waitFor(() => expect(isRunning(helperPid)).toBe(false), { timeout: 3_000, interval: 20 });
    }, 20_000);
});
