import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { SCM_OPERATION_ERROR_CODES, SCM_RPC_TIMEOUT_MS } from '@piggercode/protocol';
import { RPC_ERROR_CODES, RPC_ERROR_MESSAGES, RPC_METHODS } from '@piggercode/protocol/rpc';
import { RpcError } from '@piggercode/protocol/rpcErrors';

import type { RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createSharedFolderHealth } from '@/integrations/folderShare/sharedFolderHealth';
import { updateSettings } from '@/persistence';
import { runGit as git } from '@/scm/rpc/__tests__/testRpcHarness';
import { createEnvKeyScope } from '@/testkit/env/envScope';

import { registerScmHandlers } from './scm';

type Call = (method: string, request: unknown, context?: RpcHandlerContext) => Promise<any>;
type MachineCall = Readonly<{ machineId: string; method: string; request: unknown; deadlineAtMs?: number }>;
type ScmDeps = NonNullable<Parameters<typeof registerScmHandlers>[2]>;

const CREDENTIALS = { token: 'account-token', encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) } };

const homeScope = createEnvKeyScope(['HOME', 'USERPROFILE']);
const tempDirectories: string[] = [];

afterEach(() => {
    homeScope.restore();
    for (const directory of tempDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

type Handler = (request: unknown, legacyLocalOptions?: undefined, context?: RpcHandlerContext) => Promise<unknown>;

function register(workingDirectory: string, deps?: ScmDeps): Call {
    const handlers = new Map<string, Handler>();
    const registrar: RpcHandlerRegistrar = {
        registerHandler(method, handler) {
            handlers.set(method, handler as Handler);
        },
    };
    registerScmHandlers(registrar, workingDirectory, deps);
    return async (method, request, context) => {
        const handler = handlers.get(method);
        if (!handler) throw new Error(`${method} is not registered`);
        // Both ways cross the relay as JSON.
        return JSON.parse(JSON.stringify(await handler(JSON.parse(JSON.stringify(request)), undefined, context)));
    };
}

function initRepository(path: string): void {
    mkdirSync(path, { recursive: true });
    git(path, ['init', '-q']);
    git(path, ['config', 'user.email', 'test@example.com']);
    git(path, ['config', 'user.name', 'Test User']);
    writeFileSync(join(path, 'changed.txt'), 'base\n');
    git(path, ['add', 'changed.txt']);
    git(path, ['commit', '-q', '-m', 'base']);
    writeFileSync(join(path, 'changed.txt'), 'base\nchanged\n');
}

/** Whether the process `pid` is still there. */
function isRunning(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

/** The computer: a home whose `code` folder it shares with the server `vm-1`, holding the repository `code/app`. */
async function setUpComputer(options: Readonly<{
    remoteCommands?: boolean;
    alsoShared?: string[];
    /** How its own handlers are set up, as on a computer that limits its folders or has folders mounted itself. */
    deps?: (home: string) => ScmDeps;
}> = {}) {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'piggercode-scm-shared-computer-')));
    tempDirectories.push(home);
    homeScope.patch({ HOME: home, USERPROFILE: home });
    initRepository(join(home, 'code', 'app'));
    initRepository(join(home, 'outside'));
    await updateSettings((current) => ({
        ...current,
        remoteCommandsEnabled: options.remoteCommands ?? true,
        sharedFolders: ['code', ...(options.alsoShared ?? [])].map((folder) => ({ folder, serverMachineId: 'vm-1' })),
    }));
    return { home, call: register(home, options.deps?.(home)) };
}

/** A mount table line as Linux writes it. */
function mountLine(path: string, source: string): string {
    return `91 30 0:52 / ${path} rw,nosuid,nodev,relatime shared:2 - fuse.sshfs ${source} rw,user_id=1000,group_id=1000\n`;
}

/** The authorized_keys line by which this server lets a computer mount folders at `places`. */
function shareLine(label: string, places: readonly string[], machineId: string): string {
    const placeArgs = places.map((place) => `'--place' '${place}'`).join(' ');
    return `restrict,command="'/opt/piggercode' 'machine' 'shared-folders' 'serve' '--label' '${label}' ${placeArgs}" `
        + `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAJVPx8qobM6cn2cdoT1VJ30fi/QBW/E9V0nQAWskEj9 piggercode-shared-folders:${machineId}\n`;
}

/**
 * The server `vm-1`, home /srv/vm unless given: the computer `mac` (machine `mac-1`) has `code` mounted at ~/code
 * and `code/app` at ~/app, and the computer `mac2` may mount a folder at ~/away but is not connected. The relay is
 * the boundary: a call to `mac-1` reaches the computer's handlers as JSON, everything on both sides runs for real.
 */
function setUpServer(computer: Call, options: Readonly<{
    /** What the relay answers instead of passing a call on. */
    relayError?: unknown;
    home?: string;
    accessPolicy?: ScmDeps['accessPolicy'];
}> = {}) {
    const home = options.home ?? '/srv/vm';
    const calls: MachineCall[] = [];
    const health = createSharedFolderHealth({
        homeDir: () => home,
        readMountinfo: () => mountLine(join(home, 'code'), 'piggercode:mac:code')
            + mountLine(join(home, 'app'), 'piggercode:mac:code%2Fapp'),
        readAuthorizedKeys: () => shareLine('mac', ['code', 'app'], 'mac-1') + shareLine('mac2', ['away'], 'mac-2'),
    });
    const call = register(home, {
        ...(options.accessPolicy ? { accessPolicy: options.accessPolicy } : {}),
        sharedFolders: {
            credentials: CREDENTIALS,
            locate: (path) => health.locate(path),
            now: () => 1_000,
            callMachine: async (params) => {
                calls.push({ machineId: params.machineId, method: params.method, request: params.request, deadlineAtMs: params.deadlineAtMs });
                if (options.relayError !== undefined) throw options.relayError;
                if (params.machineId !== 'mac-1') throw new Error(`no machine ${params.machineId}`);
                return computer(params.method, params.request);
            },
        },
    });
    return { call, calls };
}

describe.skipIf(process.platform === 'win32')('source control in a folder a computer shares with this server', () => {
    it('answers a read from the computer that shares the folder, with this server\'s paths and only reads on offer', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'piggercode-scm-shared-' }, async () => {
            const computer = await setUpComputer();
            const server = setUpServer(computer.call);

            const snapshot = await server.call(RPC_METHODS.SCM_STATUS_SNAPSHOT, { cwd: '/srv/vm/code/app' });
            const diff = await server.call(RPC_METHODS.SCM_DIFF_FILE, { cwd: '/srv/vm/code/app', path: 'changed.txt' });
            await server.call(RPC_METHODS.SCM_DIFF_COMMIT, { cwd: '/srv/vm/code/app', commit: 'HEAD' });

            expect(snapshot.success).toBe(true);
            expect(snapshot.snapshot.repo.rootPath).toBe('/srv/vm/code/app');
            expect(snapshot.snapshot.repo.worktrees.map((worktree: { path: string }) => worktree.path)).toEqual(['/srv/vm/code/app']);
            expect(snapshot.snapshot.projectKey).toBe('/srv/vm:/srv/vm/code/app');
            expect(snapshot.snapshot.entries.map((entry: { path: string }) => entry.path)).toEqual(['changed.txt']);
            expect(snapshot.snapshot.capabilities).toMatchObject({ readStatus: true, readDiffFile: true, writeCommit: false, writeInclude: false });
            expect(diff).toMatchObject({ success: true, diff: expect.stringContaining('+changed') });
            expect(server.calls[0]).toMatchObject({
                machineId: 'mac-1',
                method: RPC_METHODS.SCM_SHARED_FOLDER_READ,
                request: { folder: 'code', path: 'app', method: RPC_METHODS.SCM_STATUS_SNAPSHOT, request: {} },
            });
            // Each call is over before the app stops waiting for it; a commit's diff may wait longer.
            expect(server.calls[0]?.deadlineAtMs).toBeLessThan(1_000 + SCM_RPC_TIMEOUT_MS);
            expect(server.calls[2]?.deadlineAtMs).toBeGreaterThan(1_000 + SCM_RPC_TIMEOUT_MS);
        });
    });

    it('carries worktree paths to the computer and back, leaving out paths outside the folder', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'piggercode-scm-shared-' }, async () => {
            const computer = await setUpComputer();
            const server = setUpServer(computer.call);

            const response = await server.call(RPC_METHODS.SCM_WORKTREES_ENRICHMENT, {
                cwd: '/srv/vm/code/app',
                worktreePaths: ['/srv/vm/code/app', '/srv/vm/elsewhere'],
            });

            expect(server.calls[0]?.request).toMatchObject({ request: { worktreePaths: ['app'] } });
            expect(response).toMatchObject({ success: true, worktrees: [{ path: '/srv/vm/code/app', changeCount: 1 }] });
        });
    });

    it('reads a repository that is the shared folder itself, worktree status included', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'piggercode-scm-shared-' }, async () => {
            const computer = await setUpComputer({ alsoShared: ['code/app'] });
            const server = setUpServer(computer.call);

            const snapshot = await server.call(RPC_METHODS.SCM_STATUS_SNAPSHOT, { cwd: '/srv/vm/app' });
            const status = await server.call(RPC_METHODS.SCM_WORKTREES_ENRICHMENT, {
                cwd: '/srv/vm/app',
                worktreePaths: ['/srv/vm/app'],
            });

            expect(server.calls[0]?.request).toMatchObject({ folder: 'code/app', path: '.' });
            expect(snapshot).toMatchObject({ success: true, snapshot: { repo: { rootPath: '/srv/vm/app', worktrees: [{ path: '/srv/vm/app' }] } } });
            expect(status).toMatchObject({ success: true, worktrees: [{ path: '/srv/vm/app', changeCount: 1 }] });
        });
    });

    it('gives the worktrees\' status inside a snapshot for the worktrees in the folder, running nothing in the others', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'piggercode-scm-shared-' }, async () => {
            const computer = await setUpComputer();
            const app = join(computer.home, 'code', 'app');
            const away = join(computer.home, 'away-wt');
            const marker = join(computer.home, 'status-read-away');
            git(app, ['worktree', 'add', '-q', '-b', 'inside', join(computer.home, 'code', 'app-wt')]);
            git(app, ['worktree', 'add', '-q', '-b', 'away', away]);
            writeFileSync(join(computer.home, 'code', 'app-wt', 'new.txt'), 'new\n');
            // Reading the status of the worktree outside the folder would run this filter: its file's time changed,
            // so git reads the file again, through the filter its attributes name.
            git(app, ['config', 'filter.mark.clean', `touch '${marker}' && cat`]);
            writeFileSync(join(away, '.gitattributes'), 'changed.txt filter=mark\n');
            utimesSync(join(away, 'changed.txt'), new Date(2001, 0, 1), new Date(2001, 0, 1));
            const server = setUpServer(computer.call);

            const response = await server.call(RPC_METHODS.SCM_STATUS_SNAPSHOT, { cwd: '/srv/vm/code/app', includeWorktreeStatus: true });

            expect(response.success).toBe(true);
            expect(response.snapshot.repo.worktrees).toHaveLength(2);
            expect(response.snapshot.repo.worktrees).toEqual(expect.arrayContaining([
                expect.objectContaining({ path: '/srv/vm/code/app', changeCount: 1 }),
                expect.objectContaining({ path: '/srv/vm/code/app-wt', changeCount: 1 }),
            ]));
            expect(existsSync(marker)).toBe(false);
        });
    });

    it('shows the server a submodule in a patch by its commits only, never reading the submodule\'s repository', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'piggercode-scm-shared-' }, async () => {
            const computer = await setUpComputer();
            const app = join(computer.home, 'code', 'app');
            const sub = join(app, 'sub');
            // A checkout in the folder whose repository is outside it, added to the repository as a submodule.
            git(computer.home, ['init', '-q', `--separate-git-dir=${join(computer.home, 'outside-sub.git')}`, sub]);
            git(sub, ['config', 'user.email', 'test@example.com']);
            git(sub, ['config', 'user.name', 'Test User']);
            writeFileSync(join(sub, 'inner.txt'), 'first\n');
            git(sub, ['add', 'inner.txt']);
            git(sub, ['commit', '-q', '-m', 'first']);
            git(app, ['add', 'sub']);
            git(app, ['commit', '-q', '-m', 'add sub']);
            writeFileSync(join(sub, 'inner.txt'), 'second\n');
            git(sub, ['commit', '-q', '-am', 'second']);
            git(app, ['add', 'sub']);
            git(app, ['commit', '-q', '-m', 'move sub']);
            // Asks git to show what changed inside a submodule, read from its repository.
            git(app, ['config', 'diff.submodule', 'diff']);
            const server = setUpServer(computer.call);

            const response = await server.call(RPC_METHODS.SCM_DIFF_COMMIT, { cwd: '/srv/vm/code/app', commit: 'HEAD' });

            expect(response.success).toBe(true);
            expect(response.diff).toContain('Subproject commit');
            expect(response.diff).not.toContain('inner.txt');
            // Read on the computer itself, the repository's own setting holds.
            const here = await computer.call(RPC_METHODS.SCM_DIFF_COMMIT, { cwd: app, commit: 'HEAD' });
            expect(here.success).toBe(true);
            expect(here.diff).toContain('inner.txt');
        });
    });

    it('shows a folder that holds no repository as such, with nothing on offer to set one up', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'piggercode-scm-shared-' }, async () => {
            const computer = await setUpComputer();
            const server = setUpServer(computer.call);

            const response = await server.call(RPC_METHODS.SCM_STATUS_SNAPSHOT, { cwd: '/srv/vm/code' });

            expect(server.calls[0]?.request).toMatchObject({ folder: 'code', path: '.' });
            expect(response).toMatchObject({
                success: true,
                snapshot: { repo: { isRepo: false }, capabilities: { writeRepositoryInit: false } },
            });
            expect(response.snapshot.projectKey).toBe('/srv/vm:/srv/vm/code');
        });
    });

    it.each([
        RPC_METHODS.SCM_COMMIT_CREATE,
        RPC_METHODS.SCM_CHANGE_INCLUDE,
        RPC_METHODS.SCM_PULL_REQUEST_LIST,
        RPC_METHODS.SCM_REPOSITORY_INIT,
    ])('refuses %s in a shared folder without asking the computer or running git here', async (method) => {
        await withConfiguredDaemonTestHome({ prefix: 'piggercode-scm-shared-' }, async () => {
            const computer = await setUpComputer();
            const server = setUpServer(computer.call);

            const response = await server.call(method, { cwd: '/srv/vm/code/app', message: 'm', paths: ['changed.txt'] });

            expect(response).toMatchObject({
                success: false,
                errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED,
                failureReason: { code: 'scm_shared_read_only' },
            });
            expect(server.calls).toEqual([]);
        });
    });

    it('refuses to remove a worktree in a shared folder, also one of a repository on this machine', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'piggercode-scm-shared-' }, async () => {
            const computer = await setUpComputer();
            const serverHome = join(computer.home, 'vm');
            const mounted = join(serverHome, 'code', 'wt');
            mkdirSync(join(serverHome, 'code'), { recursive: true });
            git(join(computer.home, 'outside'), ['worktree', 'add', '-q', mounted]);
            const server = setUpServer(computer.call, { home: serverHome });

            const response = await server.call(RPC_METHODS.SCM_WORKTREE_REMOVE, {
                cwd: join(computer.home, 'outside'),
                worktreePath: mounted,
            });

            expect(response).toMatchObject({
                success: false,
                errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED,
                failureReason: { code: 'scm_shared_change_blocked' },
            });
            expect(existsSync(join(mounted, 'changed.txt'))).toBe(true);
            expect(server.calls).toEqual([]);
        });
    });

    it('touches nothing of a worktree in a shared folder that is not connected, for a repository on this machine', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'piggercode-scm-shared-' }, async () => {
            const computer = await setUpComputer();
            const outside = join(computer.home, 'outside');
            const away = join(computer.home, 'away', 'wt');
            const link = join(computer.home, 'away', 'link');
            mkdirSync(join(computer.home, 'away'));
            git(outside, ['worktree', 'add', '-q', '-b', 'away', away]);
            symlinkSync(away, link);
            // This machine lets the computer mac2 mount a folder at ~/away, and nothing is mounted there now.
            mkdirSync(join(computer.home, '.ssh'));
            writeFileSync(join(computer.home, '.ssh', 'authorized_keys'), shareLine('mac2', ['away'], 'mac-2'));

            const snapshot = await computer.call(RPC_METHODS.SCM_STATUS_SNAPSHOT, { cwd: outside, includeWorktreeStatus: true });

            expect(snapshot.success).toBe(true);
            expect(snapshot.snapshot.repo.worktrees).toEqual(expect.arrayContaining([
                expect.objectContaining({ path: outside, changeCount: 1 }),
            ]));
            const awayWorktree = snapshot.snapshot.repo.worktrees.find((worktree: { path: string }) => worktree.path === away);
            expect(awayWorktree).toBeDefined();
            expect(awayWorktree).not.toHaveProperty('changeCount');
            expect(awayWorktree).not.toHaveProperty('lastActivityAt');
            // Asked for by name it has no status either, and a link there is not followed.
            expect(await computer.call(RPC_METHODS.SCM_WORKTREES_ENRICHMENT, { cwd: outside, worktreePaths: [away] }))
                .toEqual({ success: true, worktrees: [{ path: away }] });
            expect(await computer.call(RPC_METHODS.SCM_WORKTREES_ENRICHMENT, { cwd: outside, worktreePaths: [link] }))
                .toEqual({ success: true, worktrees: [] });
        });
    });

    it.each([RPC_METHODS.SCM_STATUS_SNAPSHOT, RPC_METHODS.SCM_COMMIT_CREATE])(
        'under restricted roots, refuses %s in a shared folder for that reason, asking nothing',
        async (method) => {
            await withConfiguredDaemonTestHome({ prefix: 'piggercode-scm-shared-' }, async () => {
                const computer = await setUpComputer();
                const server = setUpServer(computer.call, { accessPolicy: { kind: 'restrictedRoots', roots: ['/srv/vm'] } });

                const response = await server.call(method, { cwd: '/srv/vm/code/app', message: 'm' });

                expect(response).toMatchObject({
                    success: false,
                    errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
                    failureReason: { code: 'scm_shared_restricted' },
                });
                expect(server.calls).toEqual([]);
            });
        },
    );

    it('names the computer of a folder that is not mounted, asking nothing', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'piggercode-scm-shared-' }, async () => {
            const computer = await setUpComputer();
            const server = setUpServer(computer.call);

            const response = await server.call(RPC_METHODS.SCM_STATUS_SNAPSHOT, { cwd: '/srv/vm/away/project' });

            expect(response).toMatchObject({
                success: false,
                errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
                failureReason: { code: 'shared_folder_unavailable', params: { path: '~/away', computer: 'mac2' } },
            });
            expect(response.error).toContain('mac2');
            expect(response.error).toContain('~/away');
            expect(server.calls).toEqual([]);
        });
    });

    it.each([
        {
            relay: 'has no handler for it there (asleep, offline or older)',
            error: new RpcError(RPC_ERROR_MESSAGES.METHOD_NOT_AVAILABLE, RPC_ERROR_CODES.METHOD_NOT_AVAILABLE),
            says: 'cannot answer now',
            reason: 'shared_computer_unavailable',
        },
        {
            relay: 'finds the computer without the method (older)',
            error: new RpcError(RPC_ERROR_MESSAGES.METHOD_NOT_FOUND, RPC_ERROR_CODES.METHOD_NOT_FOUND),
            says: 'cannot answer now',
            reason: 'shared_computer_unavailable',
        },
        {
            relay: 'gets no answer in time',
            error: Object.assign(new Error('Machine RPC call timeout'), { code: 'MACHINE_RPC_TIMEOUT' }),
            says: 'did not answer in time',
            reason: 'shared_computer_timeout',
        },
    ])('says in one line why the computer cannot be asked when the relay $relay', async ({ error, says, reason }) => {
        await withConfiguredDaemonTestHome({ prefix: 'piggercode-scm-shared-' }, async () => {
            const computer = await setUpComputer();
            const server = setUpServer(computer.call, { relayError: error });

            const response = await server.call(RPC_METHODS.SCM_STATUS_SNAPSHOT, { cwd: '/srv/vm/code/app' });

            expect(response).toMatchObject({ success: false, errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED });
            expect(response.error).toContain('mac');
            expect(response.error).toContain(says);
            expect(response.error).not.toContain('\n');
            expect(response.failureReason).toEqual({ code: reason, params: { computer: 'mac' } });
        });
    });

    it('passes on what the computer refuses, as the computer says it', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'piggercode-scm-shared-' }, async () => {
            const computer = await setUpComputer({ remoteCommands: false });
            const server = setUpServer(computer.call);

            const response = await server.call(RPC_METHODS.SCM_STATUS_SNAPSHOT, { cwd: '/srv/vm/code/app' });

            expect(response).toMatchObject({ success: false, errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED });
            expect(response.error).toContain('Remote commands are turned off');
            expect(response.failureReason).toEqual({ code: 'shared_computer_commands_off' });
            expect(response).not.toHaveProperty('snapshot');
        });
    });

    it('leaves a place outside the shared folders to this machine', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'piggercode-scm-shared-' }, async () => {
            const computer = await setUpComputer();
            const server = setUpServer(computer.call);

            const response = await server.call(RPC_METHODS.SCM_STATUS_SNAPSHOT, { cwd: join(computer.home, 'outside') });

            expect(response).toMatchObject({ success: true, snapshot: { repo: { rootPath: join(computer.home, 'outside') } } });
            expect(server.calls).toEqual([]);
        });
    });

    it('answers on the computer with paths relative to the folder, and no path of its own', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'piggercode-scm-shared-' }, async () => {
            const computer = await setUpComputer();
            const app = join(computer.home, 'code', 'app');
            git(app, ['remote', 'add', 'origin', 'git@github.com:o/r.git']);
            git(app, ['remote', 'add', 'nearby', join(computer.home, 'outside')]);
            git(app, ['remote', 'add', 'by-url', `file://${join(computer.home, 'outside')}`]);

            const response = await computer.call(RPC_METHODS.SCM_SHARED_FOLDER_READ, {
                folder: 'code',
                path: 'app',
                method: RPC_METHODS.SCM_STATUS_SNAPSHOT,
                request: {},
            });

            expect(response).toMatchObject({ success: true, snapshot: { repo: { rootPath: 'app', worktrees: [{ path: 'app' }] } } });
            expect(response.snapshot.repo.remotes).toEqual(expect.arrayContaining([
                expect.objectContaining({ name: 'origin', fetchUrl: 'git@github.com:o/r.git' }),
                { name: 'nearby' },
                { name: 'by-url' },
            ]));
            expect(JSON.stringify(response)).not.toContain(computer.home);
        });
    });

    it('keeps its own paths out of what it says when it cannot read, also the real place of a folder that is a link', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'piggercode-scm-shared-' }, async () => {
            const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), 'piggercode-scm-shared-elsewhere-')));
            tempDirectories.push(elsewhere);
            initRepository(join(elsewhere, 'app'));
            const computer = await setUpComputer({
                alsoShared: ['linked'],
                deps: (home) => ({ accessPolicy: { kind: 'restrictedRoots', roots: [join(home, 'elsewhere')] } }),
            });
            // The shared folder `linked` is a link to a place outside the home.
            symlinkSync(elsewhere, join(computer.home, 'linked'));

            for (const folder of ['code', 'linked']) {
                const response = await computer.call(RPC_METHODS.SCM_SHARED_FOLDER_READ, {
                    folder,
                    path: 'app',
                    method: RPC_METHODS.SCM_LOG_LIST,
                    request: {},
                });

                expect(response).toMatchObject({ success: false });
                expect(JSON.stringify(response)).not.toContain(computer.home);
                expect(JSON.stringify(response)).not.toContain(elsewhere);
            }
        });
    });

    it('stops reading once the server stops waiting: the git running ends at once, with the filter it runs', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'piggercode-scm-shared-' }, async () => {
            const computer = await setUpComputer();
            const app = join(computer.home, 'code', 'app');
            const filterPid = join(computer.home, 'slow-filter.pid');
            // Reading the status of slow.txt runs this filter, which takes 10 s: the file's time changed, its size not.
            writeFileSync(join(app, 'slow.txt'), 'slow\n');
            writeFileSync(join(app, '.gitattributes'), 'slow.txt filter=slow\n');
            git(app, ['add', 'slow.txt', '.gitattributes']);
            git(app, ['commit', '-q', '-m', 'slow']);
            git(app, ['config', 'filter.slow.clean', `echo $$ > '${filterPid}' && sleep 10 && cat`]);
            utimesSync(join(app, 'slow.txt'), new Date(2001, 0, 1), new Date(2001, 0, 1));
            const cancel = new AbortController();

            const answer = computer.call(
                RPC_METHODS.SCM_SHARED_FOLDER_READ,
                { folder: 'code', path: 'app', method: RPC_METHODS.SCM_STATUS_SNAPSHOT, request: {} },
                { signal: cancel.signal },
            );
            await vi.waitFor(() => expect(readFileSync(filterPid, 'utf8')).toMatch(/^\d+\n$/), { timeout: 8_000, interval: 20 });
            const cancelledAtMs = Date.now();
            cancel.abort();
            await answer;

            expect(Date.now() - cancelledAtMs).toBeLessThan(3_000);
            const pid = Number(readFileSync(filterPid, 'utf8').trim());
            await vi.waitFor(() => expect(isRunning(pid)).toBe(false), { timeout: 3_000, interval: 20 });
        });
    }, 20_000);

    it('serves a read itself, never passing it on, also on a computer with folders mounted', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'piggercode-scm-shared-' }, async () => {
            const passedOn: string[] = [];
            const computer = await setUpComputer({
                deps: (home) => {
                    const health = createSharedFolderHealth({
                        homeDir: () => home,
                        readMountinfo: () => mountLine(join(home, 'code'), 'piggercode:other:code'),
                        readAuthorizedKeys: () => shareLine('other', ['code'], 'other-1'),
                    });
                    return {
                        sharedFolders: {
                            credentials: CREDENTIALS,
                            locate: (path) => health.locate(path),
                            callMachine: async (params) => {
                                passedOn.push(params.method);
                                throw new Error('passed on');
                            },
                        },
                    };
                },
            });

            const response = await computer.call(RPC_METHODS.SCM_SHARED_FOLDER_READ, {
                folder: 'code',
                path: 'app',
                method: RPC_METHODS.SCM_LOG_LIST,
                request: {},
            });

            expect(response).toMatchObject({ success: true });
            expect(passedOn).toEqual([]);
        });
    });

    it.each([
        {
            refusal: 'while Remote commands are off',
            setUp: () => setUpComputer({ remoteCommands: false }),
            ask: { folder: 'code', path: 'app' },
            errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
        },
        {
            refusal: 'in a folder it does not share',
            setUp: () => setUpComputer(),
            ask: { folder: 'outside', path: '.' },
            errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
        },
        {
            refusal: 'for a path that climbs out of the folder',
            setUp: () => setUpComputer(),
            ask: { folder: 'code', path: '../outside' },
            errorCode: SCM_OPERATION_ERROR_CODES.INVALID_PATH,
        },
        {
            refusal: 'through a link that leads out of the folder',
            setUp: async () => {
                const computer = await setUpComputer();
                symlinkSync(join(computer.home, 'outside'), join(computer.home, 'code', 'link'));
                return computer;
            },
            ask: { folder: 'code', path: 'link' },
            errorCode: SCM_OPERATION_ERROR_CODES.INVALID_PATH,
        },
        {
            refusal: 'in a repository that starts above the folder',
            setUp: async () => {
                const computer = await setUpComputer({ alsoShared: ['code/app/sub'] });
                mkdirSync(join(computer.home, 'code', 'app', 'sub'));
                return computer;
            },
            ask: { folder: 'code/app/sub', path: '.' },
            errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
            reason: 'shared_repository_outside',
        },
        {
            refusal: 'in a worktree whose repository is outside the folder',
            setUp: async () => {
                const computer = await setUpComputer();
                git(join(computer.home, 'outside'), ['worktree', 'add', '-q', join(computer.home, 'code', 'wt')]);
                return computer;
            },
            ask: { folder: 'code', path: 'wt' },
            errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
            reason: 'shared_repository_outside',
        },
        {
            refusal: 'in a checkout whose .git is a link out of the folder',
            setUp: async () => {
                const computer = await setUpComputer();
                mkdirSync(join(computer.home, 'code', 'linked'));
                symlinkSync(join(computer.home, 'outside', '.git'), join(computer.home, 'code', 'linked', '.git'));
                return computer;
            },
            ask: { folder: 'code', path: 'linked' },
            errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
        },
        {
            refusal: 'for a method that is not a read',
            setUp: () => setUpComputer(),
            ask: { folder: 'code', path: 'app', method: RPC_METHODS.SCM_COMMIT_CREATE, request: { message: 'm' } },
            errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
        },
    ])('refuses on the computer $refusal', async ({ setUp, ask, errorCode, reason }) => {
        await withConfiguredDaemonTestHome({ prefix: 'piggercode-scm-shared-' }, async () => {
            const computer = await setUp();

            const response = await computer.call(RPC_METHODS.SCM_SHARED_FOLDER_READ, {
                method: RPC_METHODS.SCM_LOG_LIST,
                request: {},
                ...ask,
            });

            expect(response).toMatchObject({ success: false, errorCode, ...(reason ? { failureReason: { code: reason } } : {}) });
            expect(response).not.toHaveProperty('entries');
            expect(response.error).not.toContain('\n');
        });
    });
});
