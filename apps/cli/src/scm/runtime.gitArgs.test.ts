import { spawn } from 'child_process';
import { EventEmitter } from 'node:events';

import { beforeEach, describe, expect, it, vi } from 'vitest';

const sharedFolderMocks = vi.hoisted(() => ({
    isInSharedFolder: vi.fn<(cwd: string) => boolean>(() => false),
    checkSharedFolderPath: vi.fn<
        (cwd: string) => Promise<{ problem: string | null }>
    >(async () => ({ problem: null })),
}));

vi.mock('child_process', () => ({ spawn: vi.fn() }));
vi.mock('@/integrations/folderShare/sharedFolderHealth', () => ({
    isInSharedFolder: sharedFolderMocks.isInSharedFolder,
    checkSharedFolderPath: sharedFolderMocks.checkSharedFolderPath,
}));

import { runScmCommand } from './runtime';

function mockSpawnExitZero() {
    vi.mocked(spawn).mockImplementationOnce(() => {
        const child = Object.assign(new EventEmitter(), {
            stdout: new EventEmitter(),
            stderr: new EventEmitter(),
            stdin: null,
        });
        queueMicrotask(() => child.emit('close', 0));
        return child as unknown as ReturnType<typeof spawn>;
    });
}

describe('runScmCommand Git reads', () => {
    beforeEach(() => {
        vi.mocked(spawn).mockReset();
        sharedFolderMocks.isInSharedFolder.mockReset();
        sharedFolderMocks.isInSharedFolder.mockReturnValue(false);
        sharedFolderMocks.checkSharedFolderPath.mockReset();
        sharedFolderMocks.checkSharedFolderPath.mockResolvedValue({ problem: null });
    });

    it.each([
        { args: ['status', '--porcelain=v2'], globalArgs: ['--no-optional-locks'] },
        { args: ['diff', '--numstat', '-z'], globalArgs: ['--no-optional-locks', '-c', 'diff.autoRefreshIndex=false'] },
    ])('disables optional index writes for $args', async ({ args, globalArgs }) => {
        mockSpawnExitZero();

        const cwd = process.cwd();
        await runScmCommand({ bin: 'git', cwd, args });

        expect(spawn).toHaveBeenLastCalledWith('git', [...globalArgs, ...args], expect.objectContaining({ cwd }));
    });

    it('places Git global flags before -C when running against a shared folder and leaves Sapling --cwd intact', async () => {
        sharedFolderMocks.isInSharedFolder.mockReturnValue(true);
        const sharedCwd = '/mnt/shared/project';

        mockSpawnExitZero();
        await runScmCommand({ bin: 'git', cwd: sharedCwd, args: ['diff', '--numstat'] });
        expect(spawn).toHaveBeenLastCalledWith(
            'git',
            ['--no-optional-locks', '-c', 'diff.autoRefreshIndex=false', '-C', sharedCwd, 'diff', '--numstat'],
            expect.objectContaining({ cwd: '/' }),
        );

        mockSpawnExitZero();
        await runScmCommand({ bin: 'sl', cwd: sharedCwd, args: ['status'] });
        expect(spawn).toHaveBeenLastCalledWith(
            'sl',
            ['--cwd', sharedCwd, 'status'],
            expect.objectContaining({ cwd: '/' }),
        );
    });
});
