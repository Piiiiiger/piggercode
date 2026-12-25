import {
  projectMapFilePath,
  serializeProjectMap,
  type ProjectMapAgentId,
  type ProjectMapGenerationV1,
} from '@piggercode/protocol';

import { daemonHostsAgents } from '@/daemon/agentHosting';
import { createActionOperationRunner } from '@/daemon/actionOperations/actionOperationRunner';
import { createActionOperationStore } from '@/daemon/actionOperations/actionOperationStore';
import { filesystemPathComparisonKey } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { logger } from '@/ui/logger';

import { askForProjectMap } from './askForProjectMap';
import { compareProject, type ReadProjectLog } from './projectChanges';
import { listProjectFiles, projectHas, type ProjectFiles } from './projectFiles';
import { findProjectMap, isLimitNotice, keepRealPaths } from './projectMapAnswer';
import { writeProjectMapBase, type ProjectMapBase } from './projectMapBase';
import { ProjectMapGenerationError, untilStopped, whereItCameFrom } from './projectMapGenerationError';
import { checkPlaceForNewMap, writeNewProjectMap } from './writeNewProjectMap';

type StartParams = Readonly<{
  /** The project's folder on this machine, absolute. */
  folder: string;
  agentId: ProjectMapAgentId;
  language: string;
  /** Whether this machine may write at `path` now. */
  mayWrite: (path: string) => Promise<boolean>;
  readLog: ReadProjectLog;
}>;

export type ProjectMapGenerations = Readonly<{
  /** Begins one in the folder, or answers with the one that is under way there. */
  start: (params: StartParams) => ProjectMapGenerationV1;
  get: (folder: string) => ProjectMapGenerationV1 | null;
  /** Stops the one the user saw. Answers how the folder's last one stands, which may be another. */
  stop: (folder: string, generationId: string) => ProjectMapGenerationV1 | null;
}>;

/** How the project stands before the AI looks at it: its map will be right for that. Null when that cannot be told now. */
async function howItStands(folder: string, files: ProjectFiles, readLog: ReadProjectLog, signal: AbortSignal): Promise<ProjectMapBase | null> {
  try {
    return (await compareProject({ folder, base: {}, readLog, signal, listNames: async () => files.whole })).now;
  } catch (error) {
    signal.throwIfAborted();
    logger.infoFile('[project-map] How the project stands is not recorded: the first update begins from what it finds', whereItCameFrom(error));
    return null;
  }
}

/** The jobs belong to this machine and are asked for by folder only, so all have the same scope and action. */
const SCOPE = { accountId: 'this-machine', machineId: 'this-machine' };
const ACTION = 'project-map.generate';

export function createProjectMapGenerations(ask: typeof askForProjectMap = askForProjectMap): ProjectMapGenerations {
  // A set of its own, so that nothing here is in the app's list of background work, its badges or its inbox.
  const store = createActionOperationStore();
  const runner = createActionOperationRunner({ store });
  const lastByFolder = new Map<string, Readonly<{ generationId: string; agentId: ProjectMapAgentId }>>();

  const get = (folder: string): ProjectMapGenerationV1 | null => {
    const last = lastByFolder.get(filesystemPathComparisonKey(folder));
    const job = last && store.get(last.generationId, SCOPE);
    if (!job) return null;
    const { progress } = job;
    const state = job.settledAt === undefined
      ? (progress?.kind === 'phase' ? 'stopping' as const : 'running' as const)
      : job.state === 'succeeded' ? 'done' as const : job.state === 'cancelled' ? 'stopped' as const : 'failed' as const;
    return {
      ...last,
      state,
      elapsedMs: Math.max(0, (job.settledAt ?? Date.now()) - job.createdAt),
      ...(state === 'running' && progress?.kind === 'indeterminate' && progress.label ? { lookingAt: progress.label } : {}),
      ...(job.error ? { errorCode: job.error.errorCode } : {}),
    };
  };

  const start = ({ folder, agentId, language, mayWrite, readLog }: StartParams): ProjectMapGenerationV1 => {
    const key = filesystemPathComparisonKey(folder);
    const started = runner.startHistorical({
      request: { actionId: ACTION, input: null, scope: {} },
      scope: SCOPE,
      title: ACTION,
      cancellation: 'supported',
      exclusiveKey: key,
      execute: async ({ signal, update }) => {
        const checkAllowed = async (): Promise<void> => {
          if (!await untilStopped(signal, mayWrite(projectMapFilePath(folder)))) throw new ProjectMapGenerationError('folder_unavailable');
        };
        try {
          if (!daemonHostsAgents()) throw new ProjectMapGenerationError('agents_not_hosted');
          await checkAllowed();
          await checkPlaceForNewMap(folder, signal);
          const onLookingAt = (path: string): void => update({ progress: { kind: 'indeterminate', label: path } });
          const files = await listProjectFiles(folder, signal, onLookingAt);
          const stood = await howItStands(folder, files, readLog, signal);
          const answer = await ask({ folder, agentId, language, files, signal, onLookingAt });
          const map = findProjectMap(answer);
          if (!map) throw new ProjectMapGenerationError(isLimitNotice(answer) ? 'usage_limit' : 'not_a_map');
          const root = await keepRealPaths(map.root, async (path) => await projectHas(folder, path, signal));
          await checkAllowed();
          await writeNewProjectMap(folder, serializeProjectMap({ ...map, root }), signal, () => update({ cancellation: 'unsupported' }));
          // The map is there, whatever becomes of this record.
          if (stood) await writeProjectMapBase(folder, stood).catch((error: unknown) => logger.infoFile('[project-map] How the project stood could not be recorded', whereItCameFrom(error)));
          return null;
        } catch (error) {
          signal.throwIfAborted();
          const code = error instanceof ProjectMapGenerationError ? error.code : 'failed';
          logger.infoFile('[project-map] Not generated', { agentId, code, ...whereItCameFrom(error) });
          return code;
        }
      },
      projectResult: (code) => (code ? { ok: false, errorCode: code, error: code } : { ok: true, result: null }),
    });
    if (started.kind !== 'started') throw new Error('Another kind of job has this project');
    const { operationId } = started.operation;
    if (lastByFolder.get(key)?.generationId !== operationId) lastByFolder.set(key, { generationId: operationId, agentId });
    return get(folder)!;
  };

  return {
    start,
    get,
    stop: (folder, generationId) => {
      if (get(folder)?.generationId === generationId) runner.cancel(generationId, SCOPE);
      return get(folder);
    },
  };
}

let ofThisDaemon: ProjectMapGenerations | null = null;

/** The one set of them per daemon: its request handlers can be set up more than once. */
export function projectMapGenerations(): ProjectMapGenerations {
  return (ofThisDaemon ??= createProjectMapGenerations());
}
