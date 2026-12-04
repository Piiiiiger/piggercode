import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import { SCM_OPERATION_ERROR_CODES } from '@piggercode/protocol';

import { createSharedFolderRepositoryGuard } from './sharedFolderServe';

const tempDirectories: string[] = [];

afterEach(() => {
    for (const directory of tempDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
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
