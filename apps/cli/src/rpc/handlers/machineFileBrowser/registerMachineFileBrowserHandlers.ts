import { homedir } from 'node:os'

import type { RpcHandlerRegistrar } from '@/api/rpc/types'
import {
  type FilesystemAccessPolicy,
  resolveFilesystemAccessPolicy,
} from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy'
import { resolveRealPathForAuthorization } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemPathAuthorization'
import type { MachineFileBrowserRoot } from '@piggercode/protocol'
import { RPC_METHODS } from '@piggercode/protocol/rpc'

import { resolveMachineFileBrowserConfig } from './machineFileBrowserConfig'
import { listMachineBrowseDirectory } from './listMachineBrowseDirectory'
import { listMachineBrowseRoots } from './listMachineBrowseRoots'
import { resolveMachineBrowseRoots } from './resolveMachineBrowseRoots'
import { readSharedFolders } from '@/integrations/folderShare/sharedFolderHealth'
import { listSharedFolderRoots } from '@/integrations/folderShare/sharedFolderRoots'

type RegisterMachineFileBrowserHandlersParams = Readonly<{
  rpcHandlerManager: RpcHandlerRegistrar
  accessPolicy?: FilesystemAccessPolicy
  deps?: Readonly<{
    resolveRoots?: typeof resolveMachineBrowseRoots
    /** The shared folders mounted here (`listSharedFolderRoots` in this user's home unless replaced). */
    sharedFolderRoots?: () => Promise<MachineFileBrowserRoot[]>
    maxEntries?: number
    statConcurrency?: number
    platform?: NodeJS.Platform
  }>
}>

/** The folders a restricted policy allows, by their real paths and each once; null where it restricts nothing. */
async function rootsFromRestrictedPolicy(accessPolicy: FilesystemAccessPolicy, platform: NodeJS.Platform): Promise<MachineFileBrowserRoot[] | null> {
  if (accessPolicy.kind !== 'restrictedRoots') {
    return null
  }

  const sharedFolders = readSharedFolders()
  const paths = await Promise.all(accessPolicy.roots.map((root) => resolveRealPathForAuthorization(root, platform, sharedFolders)))
  return [...new Set(paths)].map((path) => ({ id: path, label: path, path }))
}

export function registerMachineFileBrowserHandlers(params: RegisterMachineFileBrowserHandlersParams): void {
  const config = resolveMachineFileBrowserConfig()
  const resolveRoots = params.deps?.resolveRoots ?? resolveMachineBrowseRoots
  const maxEntries = params.deps?.maxEntries ?? config.maxEntries
  const statConcurrency = params.deps?.statConcurrency ?? config.statConcurrency
  const platform = params.deps?.platform ?? process.platform
  const accessPolicy = params.accessPolicy ?? resolveFilesystemAccessPolicy({ platform })
  const sharedFolderRoots = params.deps?.sharedFolderRoots ?? (async () => await listSharedFolderRoots({ homeDir: homedir() }))

  params.rpcHandlerManager.registerHandler(
    RPC_METHODS.DAEMON_FILESYSTEM_LIST_ROOTS,
    async () => await listMachineBrowseRoots({
      // The folders the user's computers share with this machine come after its own roots, so a
      // picker finds them without walking ~/local. A restricted policy lists only its own roots.
      resolveRoots: async () => await rootsFromRestrictedPolicy(accessPolicy, platform) ?? [...await resolveRoots({ platform }), ...await sharedFolderRoots()],
    }),
  )

  params.rpcHandlerManager.registerHandler(
    RPC_METHODS.DAEMON_FILESYSTEM_LIST_DIRECTORY,
    async (raw) => {
      const roots = await rootsFromRestrictedPolicy(accessPolicy, platform) ?? await resolveRoots({ platform })
      return await listMachineBrowseDirectory({
        raw,
        roots,
        platform,
        maxEntries,
        statConcurrency,
      })
    },
  )
}
