import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import { SCM_OPERATION_ERROR_CODES } from '@piggercode/protocol';

import { RPC_METHODS } from '@piggercode/protocol/rpc';

import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { updateSettings } from '@/persistence';

import { createSharedFolderRepositoryGuard, serveScmSharedFolderRead } from './sharedFolderServe';

const tempDirectories: string[] = [];

afterEach(() => {
    for (const directory of tempDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe('a refusal the computer passes on', () => {
    it('names its own paths as the server knows them, in the sentence and in the reason the app says', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'piggercode-shared-serve-' }, async () => {
            const home = realpathSync(mkdtempSync(join(tmpdir(), 'piggercode-shared-serve-home-')));
            tempDirectories.push(home);
            mkdirSync(join(home, 'code', 'app'), { recursive: true });
            const previousHome = process.env.HOME;
            process.env.HOME = home;
            try {
                await updateSettings((current) => ({
                    ...current,
                    remoteCommandsEnabled: true,
                    sharedFolders: [{ folder: 'code', serverMachineId: 'vm-1' }],
                }));
                const path = join(home, 'code', 'app');

                const response = await serveScmSharedFolderRead(
                    { folder: 'code', path: 'app', method: RPC_METHODS.SCM_LOG_LIST, request: {} },
                    async () => ({
                        success: false,
                        errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
                        error: `${path} is away`,
                        failureReason: { code: 'shared_folder_unavailable', params: { path, computer: 'tower' } },
                    }) as never,
                );

                expect(response).toMatchObject({
                    success: false,
                    error: '~/code/app is away',
                    failureReason: { code: 'shared_folder_unavailable', params: { path: '~/code/app', computer: 'tower' } },
                });
            } finally {
                process.env.HOME = previousHome;
            }
        });
    });
});

describe('the guard of a repository in a shared folder', () => {
    it('lets a Sapling checkout be read only when the store it keeps its history in is in the folder too', async () => {
        const root = realpathSync(mkdtempSync(join(tmpdir(), 'piggercode-shared-guard-')));
        tempDirectories.push(root);
        const folder = join(root, 'code');
        const own = join(folder, 'own');
        const borrowing = join(folder, 'borrowing');
        for (const checkout of [own, borrowing]) mkdirSync(join(checkout, '.sl'), { recursive: true });
        mkdirSync(join(root, 'elsewhere', '.sl'), { recursive: true });
        // A shared checkout (`sl share`) reads its history from another repository's store.
        writeFileSync(join(borrowing, '.sl', 'sharedpath'), join(root, 'elsewhere', '.sl'));
        const guard = createSharedFolderRepositoryGuard(folder);

        const refusal = await guard({ cwd: borrowing, detection: { isRepo: true, rootPath: borrowing, mode: '.sl' } });
        const pass = await guard({ cwd: own, detection: { isRepo: true, rootPath: own, mode: '.sl' } });

        expect(refusal).toMatchObject({ success: false, errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED });
        expect(pass).toBeNull();
    });
});
