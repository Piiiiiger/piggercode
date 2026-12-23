import { checkSharedFolderPath } from '@/integrations/folderShare/sharedFolderHealth';

/**
 * Why the project-scoped prompt assets in `directory` cannot be read or written now, or null: a project in a folder
 * another computer shares here while that computer is away (`checkSharedFolderPath`). Asked before every use of an
 * adapter for a project: they work synchronously, and would hold the daemon. The directory is read as
 * `resolveScopedPromptAssetRoot` reads it (trimmed), so the folder checked is the folder used.
 */
export async function projectPromptAssetShareProblem(
  scope: 'user' | 'project',
  directory: string | null | undefined,
): Promise<string | null> {
  if (scope !== 'project') return null;
  const trimmed = typeof directory === 'string' ? directory.trim() : '';
  return trimmed ? (await checkSharedFolderPath(trimmed)).problem : null;
}
