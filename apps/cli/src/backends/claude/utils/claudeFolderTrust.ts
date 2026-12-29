import { realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { configuration } from '@/configuration';
import { findCheckoutRoot, findMainCheckoutOfWorktree } from '@/scm/backends/git/checkoutIdentity';
import {
  readClaudeRootConfigFile,
  readClaudeTrustedFolders,
  resolveClaudeRootConfigPaths,
} from '../connectedServices/claudeRootConfig';
import { listClaudeConnectedServiceStableConfigDirs } from '../connectedServices/resolveClaudeConnectedServiceStableAuthDir';

/**
 * Whether the user has told Claude that they trust this folder, in their own Claude or in a session on any account.
 * Claude goes by where a folder really is; a yes covers all that lies in the folder and, for a repository, its linked
 * worktrees.
 */
export async function isFolderTrustedInClaude(directory: string): Promise<boolean> {
  const folder = await realpath(directory).catch(() => null);
  if (!folder) return false;
  const checkoutRoot = await findCheckoutRoot(folder);
  const repository = checkoutRoot && await findMainCheckoutOfWorktree(checkoutRoot);
  const covering = [...foldersUpwards(folder), ...(repository ? [repository] : [])];

  const accountConfigDirs = await listClaudeConnectedServiceStableConfigDirs(configuration.activeServerDir);
  const configs = await Promise.all([
    ...resolveClaudeRootConfigPaths(process.env),
    ...accountConfigDirs.map((dir) => join(dir, '.claude.json')),
  ].map(readClaudeRootConfigFile));
  return configs.some((config) => {
    const trusted = readClaudeTrustedFolders(config);
    return covering.some((candidate) => trusted.has(candidate));
  });
}

function foldersUpwards(folder: string): readonly string[] {
  const parent = dirname(folder);
  return parent === folder ? [folder] : [folder, ...foldersUpwards(parent)];
}
