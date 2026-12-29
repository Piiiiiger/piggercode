import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

const MONOREPO_MARKERS = [
  join('apps', 'ui', 'package.json'),
  join('apps', 'cli', 'package.json'),
  join('apps', 'server', 'package.json'),
];

/** The repository root at or above `startPath`; null outside a checkout. */
export function findMonorepoRoot(startPath) {
  const start = String(startPath ?? '').trim();
  if (!start) return null;
  for (let dir = resolve(start); ; dir = dirname(dir)) {
    if (MONOREPO_MARKERS.every((marker) => existsSync(join(dir, marker)))) return dir;
    if (dirname(dir) === dir) return null;
  }
}

/** Names of this repository's own packages that `pkgJson` depends on, in the order it lists them. */
export function collectInternalDependencyNames(
  pkgJson,
  currentPackageName = '',
  { workspacePackageNames = null } = {},
) {
  const known = workspacePackageNames ? new Set(workspacePackageNames) : null;
  const names = new Set();
  for (const field of [pkgJson?.dependencies, pkgJson?.optionalDependencies, pkgJson?.devDependencies]) {
    if (!field || typeof field !== 'object') continue;
    for (const name of Object.keys(field)) {
      const isInternal = known ? known.has(name) : name.startsWith('@piggercode/');
      if (isInternal && name !== currentPackageName) names.add(name);
    }
  }
  return [...names];
}

function readWorkspacePatterns(pkgJson) {
  const workspaces = pkgJson?.workspaces;
  if (Array.isArray(workspaces)) return workspaces;
  return Array.isArray(workspaces?.packages) ? workspaces.packages : [];
}

async function listDirectories(dir, matcher = null) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory() && (!matcher || matcher.test(entry.name)))
    .map((entry) => join(dir, entry.name));
}

function wildcardMatcher(segment) {
  const escaped = segment.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*');
  return new RegExp(`^${escaped}$`);
}

async function expandWorkspacePattern(monorepoRoot, pattern) {
  const value = String(pattern ?? '').trim();
  if (!value || value.startsWith('!')) return [];
  const segments = value.replace(/\\/g, '/').split('/').filter(Boolean);
  if (segments.length === 0 || segments.includes('**')) return [];

  let dirs = [monorepoRoot];
  for (const segment of segments) {
    dirs = segment.includes('*')
      ? (await Promise.all(dirs.map((dir) => listDirectories(dir, wildcardMatcher(segment))))).flat()
      : dirs.map((dir) => join(dir, segment));
  }
  return dirs;
}

/** The package.json of every workspace package; without a workspace list, everything in apps/ and packages/. */
export async function collectWorkspacePackageJsonPaths(monorepoRoot) {
  const rootPackageJsonPath = join(monorepoRoot, 'package.json');
  const patterns = existsSync(rootPackageJsonPath)
    ? readWorkspacePatterns(JSON.parse(await readFile(rootPackageJsonPath, 'utf8')))
    : [];

  const toPackageJsonPaths = (dirs) => [...new Set(
    dirs.map((dir) => join(dir, 'package.json')).filter((path) => existsSync(path)),
  )];

  const declared = toPackageJsonPaths(
    (await Promise.all(patterns.map((pattern) => expandWorkspacePattern(monorepoRoot, pattern)))).flat(),
  );
  if (declared.length > 0) return declared;
  return toPackageJsonPaths(
    (await Promise.all(['apps', 'packages'].map((bucket) => listDirectories(join(monorepoRoot, bucket))))).flat(),
  );
}
