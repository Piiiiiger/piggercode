import { realpath } from 'node:fs/promises';
import { relative, resolve } from 'node:path';

import { SharedFolderSearchResponseSchema, type SharedFolderSearch } from '@piggercode/protocol';
import { RPC_METHODS } from '@piggercode/protocol/rpc';

import { buildSharedFolderSearchGuide } from '@/agent/prompting/coding/sharedFoldersPromptBlocks';
import {
  askSharingComputer,
  refuseUnderRestrictedAccess,
  sharedFolderDeadline,
  sharingComputerAt,
  type MachineCall,
} from '@/integrations/folderShare/askSharingComputer';
import { checkSharedFolderPath, locateSharedFolderPath } from '@/integrations/folderShare/sharedFolderHealth';
import { isWithin } from '@/integrations/folderShare/sharedFolderMounts';
import { toSharedFolderPath } from '@/integrations/folderShare/sharedFolderPaths';
import {
  answerMcpRequest,
  callerGoneSignal,
  createPathSecret,
  isPathSecret,
  requestPath,
  sendJson,
  startLoopbackServer,
} from '@/mcp/server/loopbackServer';
import { readCredentials } from '@/persistence';
import { resolveFilesystemAccessPolicy } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { findCheckoutRoot } from '@/scm/backends/git/checkoutIdentity';
import { logger } from '@/ui/logger';
import { expandHomeDirPath } from '@/utils/path/expandHomeDirPath';

import { leaveOutOfSearch, type ForbiddenPath } from './forbiddenPaths';
import { createSearchMcpServer, type AskedSearch } from './searchTools';

/** What the user keeps the agent of a run from reading. */
export type ReadingLimits = Readonly<{
  forbidden: readonly ForbiddenPath[];
  /** Nothing outside the folder the run was started in. */
  onlyRunFolder?: boolean;
}>;

/** Asked anew at each search. Null, or an error, when nobody can tell. */
export type AskReadingLimits = (signal: AbortSignal) => Promise<ReadingLimits | null>;

/**
 * The search PiggerCode offers a run that may only look, in a folder another computer shares here: an MCP server for
 * this one agent. A backend that can hand it to its agent starts it.
 */
export type SharedFolderSearchOffer = Readonly<{
  /** The server's address, which holds its secret. */
  start: (askReadingLimits: AskReadingLimits) => Promise<string>;
}>;

export type SharedFolderSearchHost = Readonly<{
  offer: SharedFolderSearchOffer;
  /** What the agent has to know about the search, once a backend has taken the offer up. */
  guide: () => Promise<string | null>;
  stop: () => Promise<void>;
}>;

type Deps = Readonly<{
  locate: typeof locateSharedFolderPath;
  check: typeof checkSharedFolderPath;
  accessPolicy: typeof resolveFilesystemAccessPolicy;
  readCredentials: typeof readCredentials;
  callMachine?: MachineCall;
  now: () => number;
}>;

const REAL_DEPS: Deps = {
  locate: locateSharedFolderPath,
  check: checkSharedFolderPath,
  accessPolicy: resolveFilesystemAccessPolicy,
  readCredentials,
  now: Date.now,
};

const READ_ONE_BY_ONE = 'Read the files you need one by one, by path.';

/**
 * The project a run in `cwd` searches, where it really is, followed by the other names it has here: a link the run
 * was started through, the home as named. It is the checkout the folder lies in, or else the folder itself, as
 * also when the checkout reaches beyond the shared folder or a link leads into the middle of it.
 */
async function findProject(cwd: string, locate: Deps['locate'], onlyRunFolder = false): Promise<readonly [string, ...string[]]> {
  const named = resolve(cwd);
  const folder = await realpath(named);
  const mountOf = (path: string) => {
    const location = locate(path);
    return location?.kind === 'mounted' ? location : null;
  };
  const withNames = (real: string, ...names: string[]) =>
    [...new Set([real, ...names, mountOf(real)?.path ?? real])] as [string, ...string[]];
  const checkout = onlyRunFolder ? null : await findCheckoutRoot(folder);
  if (checkout !== null && mountOf(checkout)?.mount.path === mountOf(folder)?.mount.path) {
    const checkoutNamed = resolve(named, relative(folder, checkout));
    if (await realpath(checkoutNamed).catch(() => null) === checkout) return withNames(checkout, checkoutNamed);
  }
  return withNames(folder, named);
}

export function createSharedFolderSearch(args: Readonly<{ cwd: string; deps?: Deps }>): SharedFolderSearchHost {
  const deps = args.deps ?? REAL_DEPS;
  const cwd = resolve(args.cwd);
  const ended = new AbortController();
  let askReadingLimits: AskReadingLimits | null = null;
  let running: ReturnType<typeof startLoopbackServer> | null = null;
  const path = `/${createPathSecret()}`;

  const readingLimits = async (signal: AbortSignal): Promise<ReadingLimits | null> => {
    try {
      return await askReadingLimits?.(signal) ?? null;
    } catch (error) {
      logger.debug('[SHARED FOLDERS] What the agent may not read could not be found out', error);
      return null;
    }
  };

  /** What was found, or a sentence that says why nothing was looked for. */
  const search = async (asked: AskedSearch, callerGone: AbortSignal): Promise<Readonly<{ text: string; failed: boolean }>> => {
    const failed = (text: string) => ({ text, failed: true });
    const deadlineAtMs = sharedFolderDeadline(RPC_METHODS.SHARED_FOLDER_SEARCH, deps.now());
    const signal = AbortSignal.any([callerGone, ended.signal]);
    const restricted = refuseUnderRestrictedAccess(deps.accessPolicy());
    if (restricted) return failed(restricted.error);
    const { problem } = await deps.check(cwd);
    if (problem) return failed(problem);

    const limits = await readingLimits(AbortSignal.any([signal, AbortSignal.timeout(deadlineAtMs - deps.now())]));
    if (!limits) return failed(`The search cannot find out which files you may not read here, so it does not look. ${READ_ONE_BY_ONE}`);
    const names = await findProject(cwd, deps.locate, limits.onlyRunFolder);
    const [project] = names;
    const bans = names.map((name) => leaveOutOfSearch(limits.forbidden, name));
    if (bans.includes(null)) return failed('Nothing of this project may be read.');
    const wanted = resolve(cwd, expandHomeDirPath(asked.in ?? '.'));
    const projectNamed = names.find((name) => isWithin(wanted, name));
    if (!projectNamed) return failed(`That path lies outside ${JSON.stringify(project)}, which is all that can be searched.`);
    const location = deps.locate(project);
    if (!location) return failed(`This folder leads to a place that no computer shares here. ${READ_ONE_BY_ONE}`);
    const computer = sharingComputerAt(location);
    if (computer.refusal) return failed(computer.refusal.error);
    const credentials = await deps.readCredentials();
    if (!credentials) return failed(`PiggerCode is not signed in on this server, so it cannot ask the computer that shares this folder. ${READ_ONE_BY_ONE}`);

    const sent: SharedFolderSearch = {
      ...asked,
      in: toSharedFolderPath(projectNamed, wanted),
      leaveOut: [...new Set(bans.flatMap((patterns) => patterns ?? []))],
    };
    const { answer, refusal } = await askSharingComputer({
      computer,
      credentials,
      method: RPC_METHODS.SHARED_FOLDER_SEARCH,
      request: { folder: computer.mount.folder, path: toSharedFolderPath(computer.mount.path, computer.path), search: sent },
      parse: (given) => SharedFolderSearchResponseSchema.safeParse(given).data ?? null,
      deadlineAtMs,
      signal,
      ...(deps.callMachine ? { callMachine: deps.callMachine } : {}),
    });
    if (refusal) return failed(`${refusal.error} ${READ_ONE_BY_ONE}`);
    if (!answer.success) return failed(answer.error);
    // The guide, which comes before any limits are known, names the whole project.
    const place = limits.onlyRunFolder ? `(Paths count from ${JSON.stringify(project)}.)\n` : '';
    return { text: `${place}${answer.text}`, failed: false };
  };

  const guide = async (): Promise<string> => {
    const [project] = await findProject(cwd, deps.locate).catch(() => [cwd]);
    return buildSharedFolderSearchGuide(project ?? cwd);
  };

  return {
    offer: {
      start: async (ask) => {
        ended.signal.throwIfAborted();
        askReadingLimits = ask;
        running ??= startLoopbackServer(async (req, res) => {
          if (!isPathSecret(requestPath(req), path)) return sendJson(res, 403, { error: 'forbidden' });
          const callerGone = callerGoneSignal(req, res);
          await answerMcpRequest(createSearchMcpServer(await guide(), (asked) => search(asked, callerGone)), req, res);
        });
        return `${(await running).origin}${path}`;
      },
    },
    guide: async () => (running ? await guide() : null),
    stop: async () => {
      ended.abort();
      const started = await running?.catch(() => null);
      started?.server.close();
      started?.server.closeAllConnections();
    },
  };
}
