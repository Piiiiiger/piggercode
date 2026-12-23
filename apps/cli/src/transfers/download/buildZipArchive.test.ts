import { randomBytes } from 'node:crypto';
import type { WriteStream } from 'node:fs';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { withTempDir } from '@/testkit/fs/tempDir';

const written = vi.hoisted(() => [] as WriteStream[]);
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    createWriteStream: (...args: Parameters<typeof actual.createWriteStream>) => {
      const stream = actual.createWriteStream(...args);
      written.push(stream);
      return stream;
    },
  };
});

import { buildZipArchive } from './buildZipArchive';

const LIMITS = { excludedTopLevelDirs: [], maxEntryCount: 10_000, maxTotalBytes: 1e9, maxOutputBytes: 1e9 };

/** More than the streams hold back, so an archive nobody takes further would wait for ever. */
async function writeFolder(root: string): Promise<string> {
  const folder = join(root, 'folder');
  await mkdir(folder);
  for (let index = 0; index < 200; index += 1) {
    await writeFile(join(folder, `file-${String(index).padStart(3, '0')}`), randomBytes(20_000));
  }
  return folder;
}

describe('an archive that fails', () => {
  const unhandled = vi.fn();
  beforeEach(() => {
    written.length = 0;
    unhandled.mockClear();
    process.on('unhandledRejection', unhandled);
  });
  afterEach(() => {
    process.off('unhandledRejection', unhandled);
  });

  it('says why its file could not be written, also when that happens while the folder is still being read', async () => {
    await withTempDir('zip-unwritable-', async (root) => {
      const sourcePath = await writeFolder(root);
      const zipPath = join(root, 'a-folder-is-in-its-place');
      await mkdir(zipPath);

      await expect(buildZipArchive({ sourcePath, zipPath, ...LIMITS })).rejects.toMatchObject({ code: 'EISDIR' });

      expect(written.map((stream) => stream.closed)).toEqual([true]);
      expect(unhandled).not.toHaveBeenCalled();
    });
  });

  // root reads every file, whatever its mode.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('has closed its file when a file in the folder cannot be read', async () => {
    await withTempDir('zip-unreadable-', async (root) => {
      const sourcePath = await writeFolder(root);
      await chmod(join(sourcePath, 'file-000'), 0o000);

      await expect(buildZipArchive({ sourcePath, zipPath: join(root, 'folder.zip'), ...LIMITS })).rejects.toMatchObject({ code: 'EACCES' });

      expect(written.map((stream) => stream.closed)).toEqual([true]);
      expect(unhandled).not.toHaveBeenCalled();
    });
  });
});
