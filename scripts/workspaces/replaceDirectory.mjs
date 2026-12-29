import { mkdir, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

// Windows refuses to rename a directory while another process (a virus scanner, a watcher) looks at it.
const WINDOWS_TRANSIENT_RENAME_CODES = new Set(['EACCES', 'EBUSY', 'EPERM']);

async function renameWithRetries(from, to, {
  platform = process.platform,
  renameImpl = rename,
  waitImpl = wait,
  maxRetries = 8,
}) {
  for (let retry = 0; ; retry += 1) {
    try {
      await renameImpl(from, to);
      return;
    } catch (error) {
      if (
        platform !== 'win32'
        || !WINDOWS_TRANSIENT_RENAME_CODES.has(error?.code)
        || retry >= maxRetries
      ) {
        throw error;
      }
      await waitImpl(Math.min(25 * (2 ** retry), 400));
    }
  }
}

function uniqueSuffix() {
  return `${Date.now()}.${process.pid}.${Math.random().toString(16).slice(2)}`;
}

/**
 * Fills a new directory with `buildFn` and only then puts it in the place of `targetDir`, so readers
 * never see a half-written build and a failed build leaves the old one as it was.
 */
export async function buildIntoTempThenReplace(targetDir, buildFn, { platform, renameImpl, waitImpl } = {}) {
  const outDir = String(targetDir ?? '').trim();
  if (!outDir) throw new Error('buildIntoTempThenReplace: missing targetDir');
  if (typeof buildFn !== 'function') throw new Error('buildIntoTempThenReplace: buildFn must be a function');

  const renameOptions = { platform, renameImpl, waitImpl };
  const parent = dirname(outDir);
  const tmpDir = join(parent, `.tmp.${uniqueSuffix()}`);
  await mkdir(tmpDir, { recursive: true });

  let backupDir = null;
  let preserveBackup = false;
  try {
    await buildFn(tmpDir);

    backupDir = join(parent, `.backup.${uniqueSuffix()}`);
    let hadExisting = false;
    try {
      await renameWithRetries(outDir, backupDir, renameOptions);
      hadExisting = true;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }

    try {
      await renameWithRetries(tmpDir, outDir, renameOptions);
    } catch (error) {
      if (hadExisting) {
        try {
          await renameWithRetries(backupDir, outDir, renameOptions);
          backupDir = null;
        } catch (restoreError) {
          preserveBackup = true;
          if (error && typeof error === 'object') error.restoreError = restoreError;
        }
      }
      throw error;
    }
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    if (backupDir && !preserveBackup) {
      await rm(backupDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
