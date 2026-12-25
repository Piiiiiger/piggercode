import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import {
  PROJECT_MAP_UPDATE_TIMEOUT_MS,
  parseProjectMap,
  projectMapCanBeEdited,
  projectMapFilePath,
  serializeProjectMap,
  type ProjectMapUpdateResponseV1,
} from '@piggercode/protocol';

import { daemonHostsAgents } from '@/daemon/agentHosting';
import { filesystemPathComparisonKey } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { logger } from '@/ui/logger';

import { askForMapUpdate } from './askForMapUpdate';
import { compareProject, type ReadProjectLog } from './projectChanges';
import { whatIsAt } from './projectFiles';
import { isLimitNotice } from './projectMapAnswer';
import { readProjectMapBase, writeProjectMapBase, type ProjectMapBase } from './projectMapBase';
import { ProjectMapGenerationError, untilStopped, whereItCameFrom } from './projectMapGenerationError';
import { applyUpdateAnswer } from './projectMapUpdateAnswer';

type GetParams = Readonly<{
  /** The project's folder on this machine, absolute. */
  folder: string;
  /** What the file of its map says now. */
  text: string;
  /** Whether this machine may write at `path` now. */
  mayWrite: (path: string) => Promise<boolean>;
  readLog: ReadProjectLog;
}>;

export type ProjectMapUpdates = Readonly<{
  /** The map as it should be now, or null when it is right. Asks an AI only when the project has changed. */
  get: (params: GetParams) => Promise<ProjectMapUpdateResponseV1>;
  /** The map with that update is saved: the project is compared with how it stood then from now on. */
  taken: (folder: string, updateId: string) => Promise<ProjectMapUpdateResponseV1>;
}>;

/** What was answered for a map while the project stood so, and has not been saved yet as far as is known. */
type Offer = Readonly<{ updateId: string; text: string; askedFor: string; now: ProjectMapBase }>;

const RIGHT_AS_IT_IS: ProjectMapUpdateResponseV1 = { ok: true, update: null };

const isSame = (a: ProjectMapBase, b: ProjectMapBase): boolean => JSON.stringify(a) === JSON.stringify(b);

export function createProjectMapUpdates(ask: typeof askForMapUpdate = askForMapUpdate): ProjectMapUpdates {
  /** The last thing done in each folder. One at a time: the next look there finds what the one before it has recorded. */
  const last = new Map<string, Promise<unknown>>();
  const offers = new Map<string, Offer>();

  const inTurn = async (
    folder: string,
    what: (key: string) => Promise<ProjectMapUpdateResponseV1>,
  ): Promise<ProjectMapUpdateResponseV1> => {
    const key = filesystemPathComparisonKey(folder);
    const mine = (last.get(key) ?? Promise.resolve()).then(async () => {
      try {
        return await what(key);
      } catch (error) {
        const errorCode = error instanceof ProjectMapGenerationError ? error.code : 'failed';
        logger.infoFile('[project-map] Not updated', { code: errorCode, ...whereItCameFrom(error) });
        return { ok: false as const, errorCode };
      }
    });
    last.set(key, mine);
    return await mine;
  };

  const get = async ({ folder, text, mayWrite, readLog }: GetParams): Promise<ProjectMapUpdateResponseV1> => await inTurn(folder, async (key) => {
    // The app waits no longer than this, and nobody else does.
    const signal = AbortSignal.timeout(PROJECT_MAP_UPDATE_TIMEOUT_MS);
    if (!await untilStopped(signal, mayWrite(projectMapFilePath(folder)))) throw new ProjectMapGenerationError('folder_unavailable');
    const map = parseProjectMap(text);
    if (!projectMapCanBeEdited(text, map)) throw new ProjectMapGenerationError('invalid_request');

    const base = await readProjectMapBase(folder);
    const { changes, now } = await compareProject({ folder, base, readLog, signal });
    const isRight = async (): Promise<ProjectMapUpdateResponseV1> => {
      if (!isSame(base, now)) await writeProjectMapBase(folder, now);
      return RIGHT_AS_IT_IS;
    };
    if (!changes || changes.added.length + changes.deleted.length + changes.modified.length === 0) return await isRight();

    const offer = offers.get(key);
    if (offer?.askedFor === text && isSame(offer.now, now)) return { ok: true, update: { updateId: offer.updateId, text: offer.text } };
    if (!daemonHostsAgents()) throw new ProjectMapGenerationError('agents_not_hosted');

    const answer = await ask({ map, changes, signal });
    const next = await applyUpdateAnswer({
      map,
      answer,
      changes,
      isThere: async (path) => await whatIsAt(join(folder, path), signal) !== null,
    });
    if (!next) throw new ProjectMapGenerationError(isLimitNotice(answer) ? 'usage_limit' : 'failed');
    if (next === map) return await isRight();
    const update = { updateId: randomUUID(), text: serializeProjectMap(next) };
    offers.set(key, { ...update, askedFor: text, now });
    return { ok: true, update };
  });

  const taken = async (folder: string, updateId: string): Promise<ProjectMapUpdateResponseV1> => await inTurn(folder, async (key) => {
    const offer = offers.get(key);
    if (offer?.updateId === updateId) {
      await writeProjectMapBase(folder, offer.now);
      offers.delete(key);
    }
    return RIGHT_AS_IT_IS;
  });

  return { get, taken };
}

let ofThisDaemon: ProjectMapUpdates | null = null;

/** The one set of them per daemon: its request handlers can be set up more than once. */
export function projectMapUpdates(): ProjectMapUpdates {
  return (ofThisDaemon ??= createProjectMapUpdates());
}
