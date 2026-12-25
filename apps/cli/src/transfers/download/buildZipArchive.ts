import archiver from 'archiver';
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, stat, lstat } from 'fs/promises';
import { basename, dirname, join } from 'path';

import { readSharedFolders } from '@/integrations/folderShare/sharedFolderHealth';
import { FailureReasonError } from '@/utils/errors/failureReasonError';

function toZipEntryPath(parts: string[]): string {
  return parts.filter(Boolean).join('/').replace(/\\/g, '/');
}

export async function buildZipArchive(input: Readonly<{
  sourcePath: string;
  zipPath: string;
  excludedTopLevelDirs: readonly string[];
  maxEntryCount: number;
  maxTotalBytes: number;
  maxOutputBytes: number;
}>): Promise<void> {
  const rootStats = await stat(input.sourcePath);
  await mkdir(dirname(input.zipPath), { recursive: true });

  const archive = archiver('zip', { zlib: { level: 9 } });
  const output = createWriteStream(input.zipPath);

  const closed = new Promise<void>((resolvePromise) => {
    output.on('close', () => resolvePromise());
  });
  const failed = new Promise<never>((_resolve, rejectPromise) => {
    output.on('error', rejectPromise);
    archive.on('warning', (err: unknown) => {
      if ((err as { code?: string } | null)?.code === 'ENOENT') return;
      rejectPromise(err);
    });
    archive.on('error', rejectPromise);
  });
  // It is raised below, but may come while the folder is still being read, and one nobody handles ends the daemon.
  failed.catch(() => undefined);

  archive.pipe(output);

  let entryCount = 0;
  let totalBytes = 0;

  const rootName = basename(input.sourcePath);

  const addFile = async (filePath: string, entryPath: string): Promise<void> => {
    const fileStats = await stat(filePath);
    totalBytes += fileStats.size;
    if (totalBytes > input.maxTotalBytes) {
      throw new FailureReasonError('Zip exceeds total input size limit', { code: 'archive_too_large' });
    }
    entryCount += 1;
    if (entryCount > input.maxEntryCount) {
      throw new FailureReasonError('Zip exceeds entry count limit', { code: 'archive_too_large' });
    }
    archive.file(filePath, { name: entryPath });
  };

  const sharedFolders = readSharedFolders();
  const walkDir = async (dirPath: string, relPrefix: string): Promise<void> => {
    const entries = await readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const name = entry.name;
      if (!name) continue;

      if (dirPath === input.sourcePath && input.excludedTopLevelDirs.includes(name)) {
        continue;
      }

      const fullPath = join(dirPath, name);
      const relPath = relPrefix ? join(relPrefix, name) : name;
      const entryPath = toZipEntryPath([rootName, relPath]);

      // An archive that left out a folder another computer shares here, because that computer is away, would look complete.
      const shared = await sharedFolders.check(fullPath);
      if (shared.problem) throw new FailureReasonError(shared.problem, shared.failureReason);

      const linkStats = await lstat(fullPath);
      if (linkStats.isSymbolicLink()) continue;

      if (linkStats.isDirectory()) {
        await walkDir(fullPath, relPath);
        continue;
      }
      if (linkStats.isFile()) {
        await addFile(fullPath, entryPath);
      }
    }
  };

  try {
    if (rootStats.isFile()) {
      await addFile(input.sourcePath, toZipEntryPath([rootName]));
    } else if (rootStats.isDirectory()) {
      await walkDir(input.sourcePath, '');
    } else {
      throw new Error('Unsupported path type for zip');
    }

    // Once either has failed, nothing takes the rest of the archive, and it would never be finished.
    await Promise.race([failed, archive.finalize().then(() => closed)]);
  } catch (error) {
    // What was queued so far is not read and packed on, and the file is closed, for an archive nobody gets.
    archive.abort();
    output.destroy();
    await closed;
    throw error;
  }

  const zipStats = await stat(input.zipPath);
  if (zipStats.size > input.maxOutputBytes) {
    throw new FailureReasonError('Zip exceeds output size limit', { code: 'archive_too_large' });
  }
}
