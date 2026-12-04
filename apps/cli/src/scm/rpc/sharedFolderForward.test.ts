import { describe, expect, it } from 'vitest';
import { SCM_OPERATION_ERROR_CODES } from '@piggercode/protocol';
import { RPC_METHODS } from '@piggercode/protocol/rpc';

import { createSharedFolderHealth } from '@/integrations/folderShare/sharedFolderHealth';

import { routeScmInSharedFolder } from './sharedFolderForward';

const CREDENTIALS = { token: 'account-token', encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) } };

/** A server whose home /srv/vm has the computer `mac`'s folder `code` mounted at ~/code. */
const health = createSharedFolderHealth({
    homeDir: () => '/srv/vm',
    readMountinfo: () =>
        '91 30 0:52 / /srv/vm/code rw,nosuid,nodev,relatime shared:2 - fuse.sshfs piggercode:mac:code rw,user_id=1000,group_id=1000\n',
    readAuthorizedKeys: () => '',
});

describe('routeScmInSharedFolder', () => {
    it('refuses a pull request worktree made from a checkout in a shared folder, and leaves a local checkout here', async () => {
        const prepare = (mode: 'local' | 'worktree') => {
            const request = { cwd: '/srv/vm/local', sourcePath: '/srv/vm/code/app', mode };
            return routeScmInSharedFolder({
                method: RPC_METHODS.SCM_PULL_REQUEST_PREPARE_WORKTREE,
                request,
                workingDirectory: '/srv/vm',
                accessPolicy: { kind: 'osUser' },
                routing: {
                    credentials: CREDENTIALS,
                    locate: (path) => health.locate(path),
                    callMachine: async () => {
                        throw new Error('the computer was asked');
                    },
                },
            });
        };

        expect(await prepare('worktree')).toMatchObject({
            success: false,
            errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED,
        });
        // A local checkout happens in the call's own place, which is here: this machine serves it.
        expect(await prepare('local')).toBeNull();
    });
});
