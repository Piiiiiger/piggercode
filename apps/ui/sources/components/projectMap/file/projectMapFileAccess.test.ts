import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RPC_METHODS } from '@piggercode/protocol/rpc';

import { createProjectMapTestMachine } from '../projectMapTestHelpers';

const machine = vi.hoisted(() => ({ rpc: null as null | ((request: unknown) => Promise<unknown>) }));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: (request: unknown) => machine.rpc!(request),
}));

const { keepProjectMapOutOfGit, readProjectMapFile, writeProjectMapFile } = await import('./projectMapFileAccess');

const target = { serverId: 's2', machineId: 'm1', folder: '/w/app' };
const FILE = '/w/app/.piggercode/project-map.md';
const IGNORE = '/w/app/.piggercode/.gitignore';
let computer: ReturnType<typeof createProjectMapTestMachine>;

function use(initial: Parameters<typeof createProjectMapTestMachine>[0]) {
    computer = createProjectMapTestMachine(initial);
    machine.rpc = computer.rpc as never;
}

beforeEach(() => use({ folders: ['/w/app'] }));

describe('reading the project map file', () => {
    it('gives the text with the hash of the bytes the file has', async () => {
        use({ files: { [FILE]: '\uFEFF# A\n' } });
        const read = await readProjectMapFile(target);
        expect(read).toMatchObject({ kind: 'file', version: { text: '# A\n' } });
        expect(computer.calls).toEqual([{ method: RPC_METHODS.READ_FILE, path: FILE, serverId: 's2', machineId: 'm1' }]);
        // The hash is of the file's own bytes, mark included: writing with it is accepted.
        const version = read.kind === 'file' ? read.version : null;
        expect(await writeProjectMapFile(target, '# B\n', version!.hash)).toMatchObject({ kind: 'written' });
    });

    it('says there is none only when the computer looked and found none', async () => {
        expect(await readProjectMapFile(target)).toEqual({ kind: 'nothing' });
        computer.beforeNext(RPC_METHODS.READ_FILE, () => ({ success: false, error: 'The computer that shares this folder is not answering' }));
        computer.beforeNext(RPC_METHODS.STAT_FILE, () => ({ success: false, error: 'The computer that shares this folder is not answering' }));
        expect(await readProjectMapFile(target)).toEqual({ kind: 'failed', message: 'The computer that shares this folder is not answering' });
        computer.beforeNext(RPC_METHODS.READ_FILE, () => { throw new Error('machine offline'); });
        computer.beforeNext(RPC_METHODS.STAT_FILE, () => { throw new Error('machine offline'); });
        expect(await readProjectMapFile(target)).toEqual({ kind: 'failed', message: 'machine offline' });
    });

    it('says when something else is in its place', async () => {
        use({ folders: ['/w/app', FILE] });
        expect(await readProjectMapFile(target)).toEqual({ kind: 'notText' });
        use({});
        computer.setFile(FILE, Buffer.from([0x23, 0x20, 0xc4, 0xe3])); // GBK text is not UTF-8: rewriting it would ruin it
        expect(await readProjectMapFile(target)).toEqual({ kind: 'notText' });
    });

    it('reads a file that ends in the middle of a character only when it is how the edit to be saved begins', async () => {
        use({});
        computer.setFile(FILE, Buffer.from('# 骨架').subarray(0, -1));
        expect(await readProjectMapFile(target, { text: '# 骨架\n\n- 甲\n', version: null })).toMatchObject({ kind: 'file', version: { text: '# 骨' } });
        // Anybody else's last character would be lost with the next save.
        expect(await readProjectMapFile(target, { text: '# 骨头\n', version: null })).toEqual({ kind: 'notText' });
        expect(await readProjectMapFile(target)).toEqual({ kind: 'notText' });
    });
});

describe('writing the project map file', () => {
    it('writes only over the version it was given', async () => {
        use({ files: { [FILE]: '# A\n' } });
        const read = await readProjectMapFile(target);
        const { hash } = read.kind === 'file' ? read.version : { hash: '' };
        computer.setFile(FILE, '# 别人写的\n');
        expect(await writeProjectMapFile(target, '# 我的\n', hash)).toMatchObject({ kind: 'refused', there: { version: { text: '# 别人写的\n' } } });
        expect(computer.readText(FILE)).toBe('# 别人写的\n');
    });

    it('is written only when the file says afterwards what was written', async () => {
        for (const there of ['# 很长', '# 刚被 AI 改过\n']) {
            use({ files: { [FILE]: '# A\n' } });
            const read = await readProjectMapFile(target);
            computer.beforeNext(RPC_METHODS.READ_FILE, () => computer.setFile(FILE, there));
            expect(await writeProjectMapFile(target, '# 很长的一份骨架\n', read.kind === 'file' ? read.version.hash : '')).toMatchObject({ kind: 'differs', there: { version: { text: there } } });
        }
    });

    it('never makes a project folder that is gone', async () => {
        use({ folders: ['/w'] });
        expect(await writeProjectMapFile(target, '# A\n', null)).toEqual({ kind: 'folderGone' });
        expect(computer.writes()).toEqual([]);
        expect(computer.hasFolder('/w/app')).toBe(false);
    });
});

describe('keeping the project map out of Git', () => {
    it('writes the two lines where there is no ignore file yet', async () => {
        expect(await keepProjectMapOutOfGit(target)).toEqual({ kind: 'done', ownRules: false });
        expect(computer.readText(IGNORE)).toBe('project-map.md\n.gitignore\n');
        expect(await keepProjectMapOutOfGit(target)).toEqual({ kind: 'done', ownRules: false });
        expect(computer.writes()).toEqual([IGNORE]);
    });

    it('keeps the lines that were there, byte for byte, and adds what is missing', async () => {
        use({ folders: ['/w/app'] });
        computer.setFile(IGNORE, Buffer.concat([Buffer.from('project-map.md\r\n*.log'), Buffer.from([0xc4, 0xe3])]));
        expect(await keepProjectMapOutOfGit(target)).toEqual({ kind: 'done', ownRules: true });
        const bytes = Buffer.from(String((await computer.rpc({ machineId: 'm1', method: RPC_METHODS.READ_FILE, payload: { path: IGNORE } }) as { content: string }).content), 'base64');
        expect(bytes.equals(Buffer.concat([Buffer.from('project-map.md\r\n*.log'), Buffer.from([0xc4, 0xe3]), Buffer.from('\n.gitignore\n')]))).toBe(true);
    });

    it('does not make a project folder that was deleted meanwhile, nor anything in it', async () => {
        use({ folders: ['/w'] });
        expect(await keepProjectMapOutOfGit(target)).toEqual({ kind: 'folderGone' });
        expect(computer.writes()).toEqual([]);
        expect(computer.hasFolder('/w/app')).toBe(false);
        use({ files: { '/w/app': 'a file' } });
        expect(await keepProjectMapOutOfGit(target)).toEqual({ kind: 'folderGone' });
    });

    it('gives back the rules that were there when the ignore file was not written whole', async () => {
        use({ files: { [IGNORE]: 'localrules\n' } });
        computer.beforeNext(RPC_METHODS.READ_FILE, () => undefined);
        computer.beforeNext(RPC_METHODS.READ_FILE, () => computer.setFile(IGNORE, 'localrul'));
        expect(await keepProjectMapOutOfGit(target)).toEqual({ kind: 'notWhole', before: 'localrules\n' });
    });

    it('stops when the ignore file changes at that very moment, or cannot be written', async () => {
        use({ files: { [IGNORE]: '*.log\n' } });
        computer.beforeNext(RPC_METHODS.WRITE_FILE, () => computer.setFile(IGNORE, '*.tmp\n'));
        expect(await keepProjectMapOutOfGit(target)).toEqual({ kind: 'changed' });
        expect(computer.readText(IGNORE)).toBe('*.tmp\n');
        computer.beforeNext(RPC_METHODS.WRITE_FILE, () => ({ success: false, error: 'EROFS: read-only file system' }));
        expect(await keepProjectMapOutOfGit(target)).toEqual({ kind: 'failed', message: 'EROFS: read-only file system' });
        computer.beforeNext(RPC_METHODS.STAT_FILE, () => ({ success: false, error: 'not answering' }));
        expect(await keepProjectMapOutOfGit(target)).toEqual({ kind: 'failed', message: 'not answering' });
    });
});
