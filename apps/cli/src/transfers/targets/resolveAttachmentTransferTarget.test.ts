import { describe, expect, it } from 'vitest';

import {
  resolveAttachmentTransferTarget,
  resolveConfiguredAttachmentTransferTarget,
} from './resolveAttachmentTransferTarget';
import { resolveConfiguredSessionMediaTransferTarget } from '../sessionMedia/resolveSessionMediaTransferTarget';

describe('resolveAttachmentTransferTarget', () => {
  it('keeps workspace uploads inside the workspace transfer substrate', async () => {
    expect(await resolveConfiguredAttachmentTransferTarget({
      config: {
        uploadLocation: 'workspace',
        workspaceRelativeDir: '.piggercode/uploads',
        vcsIgnoreStrategy: 'git_info_exclude',
        vcsIgnoreWritesEnabled: true,
      },
      tempUploadRoot: '/tmp/happier/uploads/session-1',
      workingDirectory: '/repo',
    })).toEqual({
      success: true,
      target: resolveAttachmentTransferTarget({
        uploadLocation: 'workspace',
        workspaceRelativeDir: '.piggercode/uploads',
        vcsIgnoreStrategy: 'git_info_exclude',
        vcsIgnoreWritesEnabled: true,
      }, '/tmp/happier/uploads/session-1'),
      uploadBasePath: '.piggercode/uploads/messages',
    });
  });

  it('rejects workspace uploads outside restricted filesystem roots', async () => {
    const result = await resolveConfiguredAttachmentTransferTarget({
      config: {
        uploadLocation: 'workspace',
        workspaceRelativeDir: '.piggercode/uploads',
        vcsIgnoreStrategy: 'git_info_exclude',
        vcsIgnoreWritesEnabled: true,
      },
      tempUploadRoot: '/tmp/happier/uploads/session-1',
      workingDirectory: '/repo',
      accessPolicy: { kind: 'restrictedRoots', roots: ['/allowed'] },
    });

    expect(result).toEqual({
      success: false,
      target: resolveAttachmentTransferTarget({
        uploadLocation: 'workspace',
        workspaceRelativeDir: '.piggercode/uploads',
        vcsIgnoreStrategy: 'git_info_exclude',
        vcsIgnoreWritesEnabled: true,
      }, '/tmp/happier/uploads/session-1'),
      error: expect.stringContaining('Access denied'),
      failureReason: { code: 'path_outside_allowed' },
    });
  });

  it('keeps os_temp uploads inside the configured temp transfer root', async () => {
    const result = await resolveConfiguredAttachmentTransferTarget({
      config: {
        uploadLocation: 'os_temp',
        workspaceRelativeDir: '.piggercode/uploads',
        vcsIgnoreStrategy: 'none',
        vcsIgnoreWritesEnabled: false,
      },
      tempUploadRoot: '/tmp/happier/uploads/session-2',
      workingDirectory: '/repo',
    });

    expect(result).toEqual({
      success: true,
      target: {
        uploadBasePath: '/tmp/happier/uploads/session-2/messages',
        additionalAllowedReadDirs: ['/tmp/happier/uploads/session-2'],
        additionalAllowedWriteDirs: ['/tmp/happier/uploads/session-2'],
      },
      uploadBasePath: '/tmp/happier/uploads/session-2/messages',
    });
  });

  it('resolves generated media into the workspace generated media directory', async () => {
    expect(await resolveConfiguredSessionMediaTransferTarget({
      category: 'generated',
      config: {
        uploadLocation: 'workspace',
        workspaceRelativeDir: '.piggercode/uploads',
        vcsIgnoreStrategy: 'git_info_exclude',
        vcsIgnoreWritesEnabled: true,
      },
      tempUploadRoot: '/tmp/happier/uploads/session-3',
      workingDirectory: '/repo',
    })).toEqual({
      success: true,
      target: {
        uploadBasePath: '.piggercode/uploads/generated',
        additionalAllowedReadDirs: [],
        additionalAllowedWriteDirs: [],
      },
      uploadBasePath: '.piggercode/uploads/generated',
    });
  });

  it('resolves artifact media into the workspace artifacts media directory', async () => {
    expect(await resolveConfiguredSessionMediaTransferTarget({
      category: 'artifacts',
      config: {
        uploadLocation: 'workspace',
        workspaceRelativeDir: ' .piggercode\\uploads ',
        vcsIgnoreStrategy: 'git_info_exclude',
        vcsIgnoreWritesEnabled: true,
      },
      tempUploadRoot: '/tmp/happier/uploads/session-4',
      workingDirectory: '/repo',
    })).toEqual({
      success: true,
      target: {
        uploadBasePath: '.piggercode/uploads/artifacts',
        additionalAllowedReadDirs: [],
        additionalAllowedWriteDirs: [],
      },
      uploadBasePath: '.piggercode/uploads/artifacts',
    });
  });

  it('rejects Windows drive-root workspace media directories', async () => {
    expect(await resolveConfiguredSessionMediaTransferTarget({
      category: 'generated',
      config: {
        uploadLocation: 'workspace',
        workspaceRelativeDir: 'C:\\Users\\alice\\.piggercode\\uploads',
        vcsIgnoreStrategy: 'git_info_exclude',
        vcsIgnoreWritesEnabled: true,
      },
      tempUploadRoot: '/tmp/happier/uploads/session-windows',
      workingDirectory: '/repo',
    })).toMatchObject({
      success: false,
      error: 'Invalid workspaceRelativeDir',
    });
  });

  it('rejects os_temp storage for durable generated media categories', async () => {
    expect(await resolveConfiguredSessionMediaTransferTarget({
      category: 'generated',
      config: {
        uploadLocation: 'os_temp',
        workspaceRelativeDir: '.piggercode/uploads',
        vcsIgnoreStrategy: 'none',
        vcsIgnoreWritesEnabled: false,
      },
      tempUploadRoot: '/tmp/happier/uploads/session-5',
      workingDirectory: '/repo',
    })).toEqual({
      success: false,
      target: {
        uploadBasePath: '/tmp/happier/uploads/session-5/generated',
        additionalAllowedReadDirs: ['/tmp/happier/uploads/session-5'],
        additionalAllowedWriteDirs: ['/tmp/happier/uploads/session-5'],
      },
      error: 'Session media category generated must use workspace storage',
    });
  });
});
