/**
 * The part of a file path before the nearest of the given folders, or `null` when it lies in none of them.
 *
 * Nearest, because a folder of the same name further up only tells where the program was put:
 * `~/src/piggercode/apps/cli/dist/index.mjs` belongs to `~/src/piggercode/apps/cli`, not to `~`.
 */
export function pathBeforeNearestFolder(path: string, folders: readonly string[]): string | null {
  const normalized = path.replaceAll('\\', '/');
  const index = Math.max(...folders.map((folder) => normalized.lastIndexOf(`/${folder}/`)));
  return index >= 0 ? normalized.slice(0, index) : null;
}
