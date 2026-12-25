import { describe, expect, it } from 'vitest';

import { RPC_METHODS } from './rpc.js';
import { ScmWorkingSnapshotSchema, type ScmWorkingSnapshot } from './scm.js';
import { createGitScmCapabilities } from './scmCapabilities.js';
import {
  ScmSharedFolderReadRequestSchema,
  isScmSharedFolderReadMethod,
  mapScmSharedFolderRequestPaths,
  mapScmSharedFolderResponsePaths,
  parseScmSharedFolderResponse,
  restrictScmSharedFolderResponse,
} from './scmSharedFolder.js';

describe('source control in a shared folder', () => {
  it('serves only the reads: every capability that needs another call is off, the reads stay as the computer has them', () => {
    const capabilities = createGitScmCapabilities({ readStash: false });

    const restricted = restrictScmSharedFolderResponse(RPC_METHODS.SCM_BACKEND_DESCRIBE, {
      success: true,
      isRepo: true,
      capabilities,
    });

    const flags = Object.entries(restricted.capabilities ?? {}).filter(([, value]) => typeof value === 'boolean');
    expect(Object.fromEntries(flags.filter(([, value]) => value === true))).toEqual({
      readStatus: true,
      readDiffFile: true,
      readDiffCommit: true,
      readLog: true,
      readBranches: true,
    });
    expect(restricted.capabilities).toMatchObject({
      readStash: false,
      worktreeCreate: false,
      readPullRequests: false,
      readHostingProvider: false,
      readHostingRepositoryPublishTargets: false,
      changeSetModel: capabilities.changeSetModel,
      supportedDiffAreas: capabilities.supportedDiffAreas,
      defaultBranchPushPolicy: capabilities.defaultBranchPushPolicy,
    });
  });

  it('leaves out of a snapshot what comes from pull requests and hosting', () => {
    const restricted = restrictScmSharedFolderResponse(RPC_METHODS.SCM_STATUS_SNAPSHOT, {
      success: true,
      snapshot: snapshot({
        hostingProvider: GITHUB,
        pullRequest: {
          provider: GITHUB,
          number: 7,
          title: 'Add a thing',
          url: 'https://github.com/o/r/pull/7',
          baseBranch: 'main',
          headBranch: 'thing',
          state: 'open',
        },
      }),
    });

    expect(restricted.snapshot).toMatchObject({ hostingProvider: null, pullRequest: null });
    expect(restricted.snapshot?.capabilities.writeCommit).toBe(false);
  });

  it('carries a snapshot\'s repository and worktree paths across, leaving out a worktree it cannot carry', async () => {
    const mapped = await mapScmSharedFolderResponsePaths(RPC_METHODS.SCM_STATUS_SNAPSHOT, {
      success: true,
      snapshot: snapshot({
        repo: {
          isRepo: true,
          rootPath: 'app',
          backendId: 'git',
          mode: '.git',
          worktrees: [
            { path: 'app', branch: 'main', isCurrent: true, isMain: true },
            { path: '../outside', branch: 'x', isCurrent: false },
            { path: 'app-wt', branch: 'y', isCurrent: false },
          ],
          remotes: [],
        },
      }),
    }, (path) => (path.startsWith('..') ? null : `/home/u/code/${path}`));

    expect(mapped?.snapshot?.repo.rootPath).toBe('/home/u/code/app');
    expect(mapped?.snapshot?.projectKey).toBe('');
    expect(mapped?.snapshot?.repo.worktrees.map((worktree) => worktree.path)).toEqual([
      '/home/u/code/app',
      '/home/u/code/app-wt',
    ]);
  });

  it('keeps only the name of a remote whose address is a path on the computer', async () => {
    const mapped = await mapScmSharedFolderResponsePaths(RPC_METHODS.SCM_STATUS_SNAPSHOT, {
      success: true,
      snapshot: snapshot({
        repo: {
          isRepo: true,
          rootPath: 'app',
          backendId: 'git',
          mode: '.git',
          worktrees: [],
          remotes: [
            { name: 'origin', fetchUrl: 'git@github.com:o/r.git', pushUrl: 'https://github.com/o/r.git' },
            { name: 'disk', fetchUrl: '/Users/u/elsewhere/r.git', pushUrl: 'file:///Users/u/elsewhere/r.git' },
            { name: 'near', fetchUrl: '../r.git' },
          ],
        },
      }),
    }, (path) => path);

    expect(mapped?.snapshot?.repo.remotes).toEqual([
      { name: 'origin', fetchUrl: 'git@github.com:o/r.git', pushUrl: 'https://github.com/o/r.git' },
      { name: 'disk' },
      { name: 'near' },
    ]);
  });

  it('refuses a snapshot whose repository root it cannot carry across', async () => {
    const mapped = await mapScmSharedFolderResponsePaths(RPC_METHODS.SCM_STATUS_SNAPSHOT, {
      success: true,
      snapshot: snapshot({
        repo: { isRepo: true, rootPath: '/elsewhere/repo', backendId: 'git', mode: '.git', worktrees: [], remotes: [] },
      }),
    }, () => null);

    expect(mapped).toBeNull();
  });

  it('carries worktree status requests and answers across, leaving out paths it cannot carry', async () => {
    const request = await mapScmSharedFolderRequestPaths(RPC_METHODS.SCM_WORKTREES_ENRICHMENT, {
      worktreePaths: ['/srv/code/app', '/srv/other/app'],
    }, (path) => (path.startsWith('/srv/code/') ? path.slice('/srv/code/'.length) : null));
    expect(request).toEqual({ worktreePaths: ['app'] });

    const response = await mapScmSharedFolderResponsePaths(RPC_METHODS.SCM_WORKTREES_ENRICHMENT, {
      success: true,
      worktrees: [{ path: 'app', changeCount: 2 }, { path: '/abs', changeCount: 1 }],
    }, async (path) => (path.startsWith('/') ? null : `/srv/code/${path}`));
    expect(response).toEqual({ success: true, worktrees: [{ path: '/srv/code/app', changeCount: 2 }] });
  });

  it('passes on why a read was refused, also a reason only a newer app knows', () => {
    const refusal = {
      success: false,
      errorCode: 'COMMAND_FAILED',
      error: 'Remote commands are turned off on this computer.',
    };
    for (const failureReason of [
      { code: 'shared_computer_commands_off' },
      { code: 'added_by_a_newer_version', params: { folder: '~/code' } },
    ]) {
      expect(parseScmSharedFolderResponse(RPC_METHODS.SCM_STATUS_SNAPSHOT, { ...refusal, failureReason }))
        .toEqual({ ...refusal, failureReason });
    }
    // An unreadable reason does not make the answer unreadable.
    expect(parseScmSharedFolderResponse(RPC_METHODS.SCM_LOG_LIST, { ...refusal, failureReason: 'off' })).toMatchObject(refusal);
  });

  it('names only reads as methods a server may ask a computer for', () => {
    expect(isScmSharedFolderReadMethod(RPC_METHODS.SCM_STATUS_SNAPSHOT)).toBe(true);
    expect(isScmSharedFolderReadMethod(RPC_METHODS.SCM_STASH_SHOW)).toBe(true);
    expect(isScmSharedFolderReadMethod(RPC_METHODS.SCM_COMMIT_CREATE)).toBe(false);
    expect(isScmSharedFolderReadMethod(RPC_METHODS.SCM_WORKTREE_CREATE)).toBe(false);

    const base = { folder: 'code', path: 'app', request: {} };
    expect(ScmSharedFolderReadRequestSchema.safeParse({ ...base, method: RPC_METHODS.SCM_LOG_LIST }).success).toBe(true);
    expect(ScmSharedFolderReadRequestSchema.safeParse({ ...base, method: RPC_METHODS.SCM_COMMIT_CREATE }).success).toBe(false);
  });
});

const GITHUB = { kind: 'github', name: 'GitHub', baseUrl: 'https://github.com', nameWithOwner: 'o/r' } as const;

function snapshot(overrides: Partial<ScmWorkingSnapshot>): ScmWorkingSnapshot {
  return ScmWorkingSnapshotSchema.parse({
    projectKey: 'k',
    fetchedAt: 1,
    repo: { isRepo: true, rootPath: 'app', backendId: 'git', mode: '.git', worktrees: [], remotes: [] },
    capabilities: createGitScmCapabilities(),
    branch: { head: 'main', upstream: null, ahead: 0, behind: 0, detached: false },
    hasConflicts: false,
    entries: [],
    totals: {
      includedFiles: 0,
      pendingFiles: 0,
      untrackedFiles: 0,
      includedAdded: 0,
      includedRemoved: 0,
      pendingAdded: 0,
      pendingRemoved: 0,
    },
    ...overrides,
  });
}
