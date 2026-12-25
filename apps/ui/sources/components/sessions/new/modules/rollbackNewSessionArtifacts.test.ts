import { describe, expect, it, vi } from 'vitest';

import { t } from '@/text';

import { rollbackNewSessionArtifacts } from './rollbackNewSessionArtifacts';

describe('rollbackNewSessionArtifacts', () => {
    it('removes created worktrees through argv-based machine RPC payloads without touching workspace artifacts', async () => {
        const machineBash = vi.fn().mockResolvedValue({ success: true, stderr: '' });

        await rollbackNewSessionArtifacts({
            machineId: 'machine-1',
            selectedPath: 'C:/repo',
            actualPath: 'C:/repo/.dev/worktree/feature branch',
            checkoutCreationDraft: { kind: 'git_worktree', displayName: 'feature/auth', baseRef: 'main' },
            serverId: 'server-b',
            machineBash,
        });

        expect(machineBash).toHaveBeenCalledWith(
            'machine-1',
            {
                argv: ['git', 'worktree', 'remove', '--force', '--', 'C:/repo/.dev/worktree/feature branch'],
            },
            'C:/repo',
            { serverId: 'server-b' },
        );
    });

    it('says that the worktree was left behind, and below it why', async () => {
        const rollback = async (stderr: string) => await rollbackNewSessionArtifacts({
            machineId: 'machine-1',
            selectedPath: '/repo',
            actualPath: '/repo/.dev/worktree/x',
            checkoutCreationDraft: { kind: 'git_worktree', displayName: 'x', baseRef: 'main' },
            machineBash: async () => ({ success: false, stderr }),
        }).then(() => null, (error: Error) => error.message);

        expect(await rollback('')).toBe(t('files.branchMenu.worktrees.removeFailed'));
        expect(await rollback("fatal: '/repo/.dev/worktree/x' is not a working tree\n"))
            .toBe(`${t('files.branchMenu.worktrees.removeFailed')}\n\nfatal: '/repo/.dev/worktree/x' is not a working tree`);
    });
});
