import { runLimitedCommand, type LimitedCommandResult } from '@/agent/runtime/process/runLimitedCommand';
import { resolveCliRuntimeAssetPath } from '@/runtime/assets/resolveCliRuntimeAssetPath';

/** `text` as a glob that means just that text; a space too, which would not count at the end of a pattern. */
export function escapeForGlob(text: string): string {
  return text.replace(/[\\*?[\]{}!# ]/gu, '\\$&');
}

/**
 * Runs the ripgrep that PiggerCode brings along and no other: not one that PATH finds, and without the launcher between
 * (`index.ts`), so that what ends the search ends the program that searches.
 */
export function runPackagedRipgrep(
  args: readonly string[],
  options: Readonly<{ cwd: string; maxOutputBytes: number; signal?: AbortSignal }>,
): Promise<LimitedCommandResult> {
  return runLimitedCommand({
    ...options,
    file: resolveCliRuntimeAssetPath('tools', 'unpacked', process.platform === 'win32' ? 'rg.exe' : 'rg'),
    args,
  });
}
