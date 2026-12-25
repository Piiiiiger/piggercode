import type { FailureReason, MachineFileBrowserRoot } from '@piggercode/protocol'

import { isFilesystemPathAbsolute } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy'
import { authorizeFilesystemPath } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemPathAuthorization'

type MachineBrowsePathValidationResult =
  | Readonly<{ valid: true; resolvedPath: string }>
  | Readonly<{ valid: false; error: string; failureReason?: FailureReason }>

type ValidateMachineBrowsePathInput = Readonly<{
  targetPath: string
  roots: readonly MachineFileBrowserRoot[]
  platform?: NodeJS.Platform
}>

/** The real path of a folder the browser may show: an absolute one within the roots (`authorizeFilesystemPath`). */
export async function validateMachineBrowsePath(
  input: ValidateMachineBrowsePathInput,
): Promise<MachineBrowsePathValidationResult> {
  const platform = input.platform ?? process.platform
  const targetPath = String(input.targetPath ?? '').trim()
  if (!targetPath) {
    return { valid: false, error: 'Path is required', failureReason: { code: 'path_invalid' } }
  }
  if (!isFilesystemPathAbsolute(targetPath, platform)) {
    return { valid: false, error: 'Path must be absolute', failureReason: { code: 'path_invalid' } }
  }

  const authorized = await authorizeFilesystemPath({
    targetPath,
    defaultDirectory: targetPath,
    accessPolicy: { kind: 'restrictedRoots', roots: input.roots.map((root) => root.path) },
    platform,
  })
  if (!authorized.valid) {
    return {
      valid: false,
      error: authorized.awayPath ? authorized.error : 'Path is outside the allowed machine browse roots',
      failureReason: authorized.failureReason,
    }
  }

  return { valid: true, resolvedPath: authorized.realPath ?? authorized.resolvedPath }
}
