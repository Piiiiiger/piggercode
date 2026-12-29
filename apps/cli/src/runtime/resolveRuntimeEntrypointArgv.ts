import { basename, dirname } from 'node:path';

import { isEmbeddedBunBundlePath } from '@/runtime/js/isEmbeddedBunBundlePath';
import { pathBeforeNearestFolder } from '@/utils/path/pathBeforeNearestFolder';

const RUNTIME_ENTRYPOINT_ARGV_SCAN_LIMIT = 3;

function normalizePathLike(pathLike: string): string {
  return String(pathLike ?? '').trim().replaceAll('\\', '/');
}

export function resolveRuntimeRootFromEntrypointPath(pathLike: string | null | undefined): string | null {
  const normalized = normalizePathLike(String(pathLike ?? ''));
  if (!normalized || isEmbeddedBunBundlePath(normalized)) {
    return null;
  }
  if (basename(normalized).toLowerCase() !== 'index.mjs') {
    return null;
  }

  return pathBeforeNearestFolder(normalized, ['package-dist', 'dist']);
}

export function resolveLaunchedRuntimeEntrypointsFromArgv(
  argv: readonly string[] = process.argv,
): string[] {
  const entrypoints: string[] = [];
  const seen = new Set<string>();
  for (const arg of argv.slice(1, RUNTIME_ENTRYPOINT_ARGV_SCAN_LIMIT)) {
    const entrypoint = String(arg ?? '').trim();
    if (!entrypoint || seen.has(entrypoint)) {
      continue;
    }
    if (!resolveRuntimeRootFromEntrypointPath(entrypoint)) {
      continue;
    }
    entrypoints.push(entrypoint);
    seen.add(entrypoint);
  }
  return entrypoints;
}

export function resolveRuntimeRootsFromLaunchedArgv(
  argv: readonly string[] = process.argv,
): string[] {
  const roots: string[] = [];
  for (const entrypoint of resolveLaunchedRuntimeEntrypointsFromArgv(argv)) {
    const root = resolveRuntimeRootFromEntrypointPath(entrypoint);
    if (root) {
      roots.push(root);
    }
  }
  return [...new Set(roots)];
}

export function resolveRuntimeRootFromPackagedBinaryPath(pathLike: string | null | undefined): string | null {
  const normalized = normalizePathLike(String(pathLike ?? ''));
  if (!normalized || isEmbeddedBunBundlePath(normalized)) {
    return null;
  }
  const fileName = basename(normalized).toLowerCase();
  if (!['piggercode', 'piggercode.exe', 'piggercode-dev', 'piggercode-dev.exe'].includes(fileName)) {
    return null;
  }
  return dirname(normalized);
}

export function resolveRuntimeRootsFromLaunchedProcess(params?: Readonly<{
  argv?: readonly string[] | null;
  currentExecPath?: string | null;
}>): string[] {
  const argv = params?.argv ?? process.argv;
  const roots = [
    ...resolveRuntimeRootsFromLaunchedArgv(argv),
    resolveRuntimeRootFromPackagedBinaryPath(params?.currentExecPath ?? process.execPath),
    resolveRuntimeRootFromPackagedBinaryPath(argv[0]),
  ].filter((root): root is string => Boolean(root));
  return [...new Set(roots)];
}
