import { readFailureReason, type FailureReason } from '@piggercode/protocol';

/** A file operation that was not done: why, in English, and as the reason the app says in its own language. */
export type FileOperationFailure = Readonly<{ success: false; error: string; failureReason?: FailureReason }>;

export function refusedFileOperation(error: string, failureReason?: FailureReason): FileOperationFailure {
  return { success: false, error, ...(failureReason ? { failureReason } : {}) };
}

/** What the operating system's error codes mean to the person who asked. */
const SYSTEM_ERROR_REASONS: Readonly<Record<string, FailureReason | undefined>> = {
  EACCES: { code: 'access_denied' },
  EPERM: { code: 'access_denied' },
  ENOENT: { code: 'path_missing' },
  EEXIST: { code: 'path_exists' },
  EISDIR: { code: 'path_is_folder' },
  ENOTDIR: { code: 'path_not_folder' },
  ENOTEMPTY: { code: 'folder_not_empty' },
  ENAMETOOLONG: { code: 'name_too_long' },
  EBUSY: { code: 'path_busy' },
  ENOSPC: { code: 'disk_full' },
  EDQUOT: { code: 'disk_full' },
  EROFS: { code: 'disk_read_only' },
  EIO: { code: 'disk_error' },
};

/** The answer for an operation that failed under way: refused with a reason of our own, or by the operating system. */
export function failedFileOperation(error: unknown, fallback: string): FileOperationFailure {
  const systemCode = (error as NodeJS.ErrnoException | null | undefined)?.code;
  return refusedFileOperation(
    error instanceof Error ? error.message : fallback,
    readFailureReason(error) ?? (typeof systemCode === 'string' ? SYSTEM_ERROR_REASONS[systemCode] : undefined),
  );
}
