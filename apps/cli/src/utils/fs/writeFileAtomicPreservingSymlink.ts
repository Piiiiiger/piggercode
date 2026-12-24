import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

function resolveSymlinkSafeWriteTarget(filePath: string): Readonly<{ targetPath: string; existingMode?: number }> {
  try {
    const lstat = lstatSync(filePath);
    const targetPath = lstat.isSymbolicLink() ? realpathSync(filePath) : filePath;
    const targetStat = statSync(targetPath);
    return { targetPath, existingMode: targetStat.mode & 0o777 };
  } catch {
    return { targetPath: filePath };
  }
}

/**
 * Replaces a file of the user's in one step. A file that is a link stays one (its target is replaced), and the file
 * keeps its mode; a new one gets `fallbackMode`. False when it could not be written.
 */
export function writeFileAtomicPreservingSymlink(filePath: string, content: string, fallbackMode?: number): boolean {
  const { targetPath, existingMode } = resolveSymlinkSafeWriteTarget(filePath);
  const mode = existingMode ?? fallbackMode;
  try {
    mkdirSync(dirname(targetPath), { recursive: true });
    const tmp = `${targetPath}.${process.pid}-${randomUUID().slice(0, 8)}.tmp`;
    try {
      writeFileSync(tmp, content, mode !== undefined ? { encoding: 'utf8', mode } : 'utf8');
      renameSync(tmp, targetPath);
      return true;
    } catch {
      rmSync(tmp, { force: true });
      return false;
    }
  } catch {
    return false;
  }
}
