import { describe, expect, it } from 'vitest';

import { FailureReasonError } from '@/utils/errors/failureReasonError';

import { failedFileOperation } from './fileOperationFailure';

describe('why a file operation failed', () => {
  it.each([
    ['EACCES', 'access_denied'],
    ['EPERM', 'access_denied'],
    ['ENOENT', 'path_missing'],
    ['EEXIST', 'path_exists'],
    ['EISDIR', 'path_is_folder'],
    ['ENOTDIR', 'path_not_folder'],
    ['ENOTEMPTY', 'folder_not_empty'],
    ['ENAMETOOLONG', 'name_too_long'],
    ['EBUSY', 'path_busy'],
    ['ENOSPC', 'disk_full'],
    ['EDQUOT', 'disk_full'],
    ['EROFS', 'disk_read_only'],
    ['EIO', 'disk_error'],
  ])('says what the system answered: %s', (code, reason) => {
    const error = Object.assign(new Error(`${code}: as the system words it`), { code });

    expect(failedFileOperation(error, 'Failed to write file')).toEqual({
      success: false,
      error: error.message,
      failureReason: { code: reason },
    });
  });

  it('keeps a reason given where it was refused, and gives none it does not know', () => {
    const away = { code: 'shared_folder_unavailable', params: { path: '~/code', computer: 'laptop' } } as const;

    expect(failedFileOperation(new FailureReasonError('~/code is away', away), 'Failed')).toEqual({
      success: false,
      error: '~/code is away',
      failureReason: away,
    });
    expect(failedFileOperation(new Error('something else'), 'Failed')).toEqual({ success: false, error: 'something else' });
    expect(failedFileOperation('not an error', 'Failed')).toEqual({ success: false, error: 'Failed' });
  });
});
