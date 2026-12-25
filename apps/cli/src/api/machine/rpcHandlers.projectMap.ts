import {
  ProjectMapGenerationRequestV1Schema,
  ProjectMapGenerationStartRequestV1Schema,
  ProjectMapGenerationStopRequestV1Schema,
  ProjectMapUpdateGetRequestV1Schema,
  ProjectMapUpdateTakenRequestV1Schema,
  SCM_OPERATION_ERROR_CODES,
  ScmLogListResponseSchema,
  type ProjectMapGenerationRequestV1,
  type ProjectMapGenerationResponseV1,
  type ProjectMapGenerationV1,
} from '@piggercode/protocol';
import { RPC_METHODS } from '@piggercode/protocol/rpc';

import type { ReadProjectLog } from '@/daemon/projectMap/projectChanges';
import { projectMapGenerations, type ProjectMapGenerations } from '@/daemon/projectMap/projectMapGenerations';
import { projectMapUpdates, type ProjectMapUpdates } from '@/daemon/projectMap/projectMapUpdates';
import type { FilesystemAccessPolicy } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { authorizeFilesystemPath, resolveFilesystemTargetPath } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemPathAuthorization';

import type { RpcHandlerManagerLike } from '../rpc/types';

export function registerProjectMapRpcHandlers(params: Readonly<{
  rpcHandlerManager: RpcHandlerManagerLike;
  workingDirectory: string;
  accessPolicy: FilesystemAccessPolicy;
  getAdditionalAllowedWriteDirs: () => readonly string[];
  generations?: ProjectMapGenerations;
  updates?: ProjectMapUpdates;
}>): void {
  const generations = params.generations ?? projectMapGenerations();
  const updates = params.updates ?? projectMapUpdates();
  const defaultDirectory = params.workingDirectory;

  /** The folder is only named here, not touched: asking how one stands must not wait for a computer that is asleep. */
  const answerTo = <Request extends ProjectMapGenerationRequestV1, Answer>(
    schema: Readonly<{ safeParse: (raw: unknown) => { success: true; data: Request } | { success: false } }>,
    answer: (folder: string, request: Request) => Answer | Promise<Answer>,
  ) => async (raw: unknown): Promise<Answer | Readonly<{ ok: false; errorCode: string }>> => {
    const request = schema.safeParse(raw);
    const folder = request.success ? resolveFilesystemTargetPath({ targetPath: request.data.directory, defaultDirectory }) : null;
    if (!request.success || !folder?.valid) return { ok: false, errorCode: 'invalid_request' };
    return await answer(folder.resolvedPath, request.data);
  };
  const stands = (generation: ProjectMapGenerationV1 | null): ProjectMapGenerationResponseV1 => ({ ok: true, generation });

  const mayWrite = async (path: string): Promise<boolean> => (await authorizeFilesystemPath({
    targetPath: path,
    defaultDirectory,
    accessPolicy: params.accessPolicy,
    additionalAllowedDirs: params.getAdditionalAllowedWriteDirs(),
  })).valid;
  const readLog: ReadProjectLog = async (request) => {
    const answer = ScmLogListResponseSchema.safeParse(await params.rpcHandlerManager.invokeLocal(RPC_METHODS.SCM_LOG_LIST, request));
    return answer.success ? answer.data : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED };
  };

  params.rpcHandlerManager.registerHandler(
    RPC_METHODS.DAEMON_PROJECT_MAP_GENERATION_START,
    answerTo(ProjectMapGenerationStartRequestV1Schema, (folder, { agentId, language }) => (
      stands(generations.start({ folder, agentId, language, mayWrite, readLog }))
    )),
  );
  params.rpcHandlerManager.registerHandler(
    RPC_METHODS.DAEMON_PROJECT_MAP_GENERATION_GET,
    answerTo(ProjectMapGenerationRequestV1Schema, (folder) => stands(generations.get(folder))),
  );
  params.rpcHandlerManager.registerHandler(
    RPC_METHODS.DAEMON_PROJECT_MAP_GENERATION_STOP,
    answerTo(ProjectMapGenerationStopRequestV1Schema, (folder, { generationId }) => stands(generations.stop(folder, generationId))),
  );
  params.rpcHandlerManager.registerHandler(
    RPC_METHODS.DAEMON_PROJECT_MAP_UPDATE_GET,
    answerTo(ProjectMapUpdateGetRequestV1Schema, (folder, { text }) => updates.get({ folder, text, mayWrite, readLog })),
  );
  params.rpcHandlerManager.registerHandler(
    RPC_METHODS.DAEMON_PROJECT_MAP_UPDATE_TAKEN,
    answerTo(ProjectMapUpdateTakenRequestV1Schema, (folder, { updateId }) => updates.taken(folder, updateId)),
  );
}
