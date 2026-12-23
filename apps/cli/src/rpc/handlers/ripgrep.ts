import { logger } from '@/ui/logger';
import type { RpcHandlerRegistrar } from '@/api/rpc/types';
import { run as runRipgrep } from '@/integrations/ripgrep/index';
import { RPC_METHODS } from '@piggercode/protocol/rpc';
import type { FilesystemAccessPolicy } from './fileSystem/accessPolicy/filesystemAccessPolicy';
import { authorizeFilesystemPath } from './fileSystem/accessPolicy/filesystemPathAuthorization';

interface RipgrepRequest {
    args: string[];
    cwd?: string;
}

interface RipgrepResponse {
    success: boolean;
    exitCode?: number;
    stdout?: string;
    stderr?: string;
    error?: string;
}

export function registerRipgrepHandler(
    rpcHandlerManager: RpcHandlerRegistrar,
    workingDirectory: string,
    opts?: Readonly<{ accessPolicy?: FilesystemAccessPolicy }>,
): void {
    const accessPolicy = opts?.accessPolicy ?? { kind: 'osUser' };
    // Ripgrep handler - raw interface to ripgrep
    rpcHandlerManager.registerHandler<RipgrepRequest, RipgrepResponse>(RPC_METHODS.RIPGREP, async (data) => {
        logger.debug('Ripgrep request with args:', data.args, 'cwd:', data.cwd);

        const cwd = await authorizeFilesystemPath({
            targetPath: data.cwd || workingDirectory,
            defaultDirectory: workingDirectory,
            accessPolicy,
        });
        if (!cwd.valid) return { success: false, error: cwd.error };

        try {
            const result = await runRipgrep(data.args, { cwd: cwd.resolvedPath });
            return {
                success: true,
                exitCode: result.exitCode,
                stdout: result.stdout.toString(),
                stderr: result.stderr.toString()
            };
        } catch (error) {
            logger.debug('Failed to run ripgrep:', error);
            return {
                success: false,
                error: error instanceof Error ? error.message : 'Failed to run ripgrep'
            };
        }
    });
}
