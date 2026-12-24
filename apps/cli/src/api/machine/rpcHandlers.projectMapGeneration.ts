import {
  ProjectMapGenerationRequestV1Schema,
  ProjectMapGenerationStartRequestV1Schema,
  ProjectMapGenerationStopRequestV1Schema,
  type ProjectMapGenerationRequestV1,
  type ProjectMapGenerationResponseV1,
  type ProjectMapGenerationV1,
} from '@piggercode/protocol';
import { RPC_METHODS } from '@piggercode/protocol/rpc';

import { projectMapGenerations, type ProjectMapGenerations } from '@/daemon/projectMap/projectMapGenerations';
import type { FilesystemAccessPolicy } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { authorizeFilesystemPath, resolveFilesystemTargetPath } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemPathAuthorization';

import type { RpcHandlerRegistrar } from '../rpc/types';

export function registerProjectMapGenerationRpcHandlers(params: Readonly<{
  rpcHandlerManager: RpcHandlerRegistrar;
  workingDirectory: string;
  accessPolicy: FilesystemAccessPolicy;
  getAdditionalAllowedWriteDirs: () => readonly string[];
  generations?: ProjectMapGenerations;
}>): void {
  const generations = params.generations ?? projectMapGenerations();
  const defaultDirectory = params.workingDirectory;

  /** The folder is only named here, not touched: asking how one stands must not wait for a computer that is asleep. */
  const answerTo = <Request extends ProjectMapGenerationRequestV1>(
    schema: Readonly<{ safeParse: (raw: unknown) => { success: true; data: Request } | { success: false } }>,
    answer: (folder: string, request: Request) => ProjectMapGenerationV1 | null,
  ) => async (raw: unknown): Promise<ProjectMapGenerationResponseV1> => {
    const request = schema.safeParse(raw);
    const folder = request.success ? resolveFilesystemTargetPath({ targetPath: request.data.directory, defaultDirectory }) : null;
    if (!request.success || !folder?.valid) return { ok: false, errorCode: 'invalid_request' };
    return { ok: true, generation: answer(folder.resolvedPath, request.data) };
  };

  params.rpcHandlerManager.registerHandler(
    RPC_METHODS.DAEMON_PROJECT_MAP_GENERATION_START,
    answerTo(ProjectMapGenerationStartRequestV1Schema, (folder, { agentId, language }) => generations.start({
      folder,
      agentId,
      language,
      mayWrite: async (path) => (await authorizeFilesystemPath({
        targetPath: path,
        defaultDirectory,
        accessPolicy: params.accessPolicy,
        additionalAllowedDirs: params.getAdditionalAllowedWriteDirs(),
      })).valid,
    })),
  );
  params.rpcHandlerManager.registerHandler(
    RPC_METHODS.DAEMON_PROJECT_MAP_GENERATION_GET,
    answerTo(ProjectMapGenerationRequestV1Schema, (folder) => generations.get(folder)),
  );
  params.rpcHandlerManager.registerHandler(
    RPC_METHODS.DAEMON_PROJECT_MAP_GENERATION_STOP,
    answerTo(ProjectMapGenerationStopRequestV1Schema, (folder, { generationId }) => generations.stop(folder, generationId)),
  );
}
