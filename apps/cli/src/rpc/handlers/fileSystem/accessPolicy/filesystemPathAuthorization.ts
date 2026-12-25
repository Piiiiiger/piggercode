import { realpath } from 'node:fs/promises';
import { basename, dirname, posix, win32 } from 'node:path';

import type { FailureReason } from '@piggercode/protocol';

import { readSharedFolders, type SharedFolders } from '@/integrations/folderShare/sharedFolderHealth';

import {
  filesystemPathComparisonKey,
  type FilesystemAccessPolicy,
  isFilesystemPathAbsolute,
  normalizeFilesystemPathForPolicy,
} from './filesystemAccessPolicy';

export type FilesystemPathAuthorizationResult =
  /** `realPath`: the path the policy was held against, where it limits the folders. */
  | Readonly<{ valid: true; resolvedPath: string; realPath?: string }>
  /** `awayPath`: the policy allows this path, but it lies in a folder another computer shares here, and that computer is away. */
  | Readonly<{ valid: false; error: string; failureReason?: FailureReason; awayPath?: string }>;

export type AuthorizeFilesystemPathInput = Readonly<{
  targetPath: unknown;
  defaultDirectory: string;
  accessPolicy: FilesystemAccessPolicy;
  additionalAllowedDirs?: readonly string[];
  platform?: NodeJS.Platform;
}>;

export type FilesystemPathAuthorizer = (
  targetPath: unknown,
) => Promise<FilesystemPathAuthorizationResult>;

function pathApi(platform: NodeJS.Platform) {
  return platform === 'win32' ? win32 : posix;
}

/**
 * `pathValue`'s real path, also for a path that does not exist yet: its deepest existing ancestor's, then the rest.
 * In a folder another computer shares here, while that computer is away: the path as written, since asking for the
 * real one would wait on that computer (`checkSharedFolderPath`).
 */
export async function resolveRealPathForAuthorization(
  pathValue: string,
  platform: NodeJS.Platform,
  sharedFolders?: SharedFolders,
): Promise<string> {
  const resolved = normalizeFilesystemPathForPolicy(pathValue, platform);
  if (platform !== process.platform) {
    return resolved;
  }
  if ((await (sharedFolders ?? readSharedFolders()).check(resolved)).problem) {
    return resolved;
  }

  const api = pathApi(platform);
  const missingSegments: string[] = [];
  let candidate = resolved;
  while (true) {
    try {
      const realAncestor = await realpath(candidate);
      return normalizeFilesystemPathForPolicy(
        api.join(realAncestor, ...missingSegments.reverse()),
        platform,
      );
    } catch {
      const parent = dirname(candidate);
      if (parent === candidate) return resolved;
      missingSegments.push(basename(candidate));
      candidate = parent;
    }
  }
}

function isWithinResolvedRoot(targetPath: string, rootPath: string, platform: NodeJS.Platform): boolean {
  const api = pathApi(platform);
  const relativePath = api.relative(rootPath, targetPath);
  return relativePath === ''
    || (relativePath !== '..' && !relativePath.startsWith(`..${api.sep}`) && !api.isAbsolute(relativePath));
}

function normalizeAdditionalAllowedDirs(
  additionalAllowedDirs: readonly string[] | undefined,
  platform: NodeJS.Platform,
): string[] {
  return (additionalAllowedDirs ?? [])
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map((value) => value.trim())
    .filter((value) => isFilesystemPathAbsolute(value, platform))
    .map((value) => normalizeFilesystemPathForPolicy(value, platform));
}

export function resolveFilesystemTargetPath(input: Readonly<{
  targetPath: unknown;
  defaultDirectory: string;
  platform?: NodeJS.Platform;
}>): FilesystemPathAuthorizationResult {
  const platform = input.platform ?? process.platform;
  const api = pathApi(platform);
  const targetPath = typeof input.targetPath === 'string' ? input.targetPath : '';
  if (targetPath.length === 0) {
    return { valid: false, error: 'Path is required', failureReason: { code: 'path_invalid' } };
  }
  if (targetPath.includes('\0')) {
    return { valid: false, error: 'Path contains invalid characters', failureReason: { code: 'path_invalid' } };
  }
  if (!input.defaultDirectory || typeof input.defaultDirectory !== 'string') {
    return { valid: false, error: 'Access denied: Invalid default directory' };
  }

  const defaultDirectory = input.defaultDirectory.trim();
  if (!isFilesystemPathAbsolute(defaultDirectory, platform)) {
    return { valid: false, error: 'Access denied: Invalid default directory' };
  }

  const resolvedPath = isFilesystemPathAbsolute(targetPath, platform)
    ? normalizeFilesystemPathForPolicy(targetPath, platform)
    : normalizeFilesystemPathForPolicy(api.resolve(defaultDirectory, targetPath), platform);

  return { valid: true, resolvedPath };
}

/**
 * The path `input.targetPath` means, once it is one this process may use now: the access policy allows it, and when
 * it lies in a folder another computer shares here, that computer answers. Nothing touches such a folder before it
 * has answered: a stat or realpath in one whose computer is asleep holds one of this process's few file threads
 * until the connection ends, and enough of them stop everything else.
 */
export async function authorizeFilesystemPath(
  input: AuthorizeFilesystemPathInput,
): Promise<FilesystemPathAuthorizationResult> {
  return await (await prepareFilesystemPathAuthorizer(input))(input.targetPath);
}

/** `authorizeFilesystemPath` for the several paths of one request: what they have in common is read once. */
export async function prepareFilesystemPathAuthorizer(
  input: Omit<AuthorizeFilesystemPathInput, 'targetPath'>,
): Promise<FilesystemPathAuthorizer> {
  const platform = input.platform ?? process.platform;
  // Paths of another platform are only compared as text: there is nothing here to touch.
  const sharedFolders = platform === process.platform ? readSharedFolders() : undefined;
  const allowedRoots = input.accessPolicy.kind === 'osUser' ? null : [
    ...input.accessPolicy.roots,
    ...normalizeAdditionalAllowedDirs(input.additionalAllowedDirs, platform),
  ];
  const realRoots = await Promise.all((allowedRoots ?? []).map(async (root) => (
    await resolveRealPathForAuthorization(root, platform, sharedFolders)
  )));
  const isAllowed = (targetPath: string, roots: readonly string[]) => {
    const targetKey = filesystemPathComparisonKey(targetPath, platform);
    return roots.some((root) => isWithinResolvedRoot(targetKey, filesystemPathComparisonKey(root, platform), platform));
  };

  return async (targetPath) => {
    const resolved = resolveFilesystemTargetPath({
      targetPath,
      defaultDirectory: input.defaultDirectory,
      platform,
    });
    if (!resolved.valid) return resolved;

    const shared = await sharedFolders?.check(resolved.resolvedPath);
    if (shared?.problem) {
      // Judged as written, and named only to who may use it: the real path is that computer's to tell.
      if (!allowedRoots || isAllowed(resolved.resolvedPath, allowedRoots)) {
        return { valid: false, error: shared.problem, failureReason: shared.failureReason, awayPath: resolved.resolvedPath };
      }
    } else if (!allowedRoots) {
      return resolved;
    } else {
      const realPath = await resolveRealPathForAuthorization(resolved.resolvedPath, platform, sharedFolders);
      if (isAllowed(realPath, realRoots)) return { ...resolved, realPath };
    }

    return {
      valid: false,
      error: `Access denied: Path '${String(targetPath ?? '')}' is outside the allowed directories`,
      failureReason: { code: 'path_outside_allowed' },
    };
  };
}
