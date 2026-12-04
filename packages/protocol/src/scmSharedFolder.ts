import { z } from 'zod';

import { RPC_METHODS } from './rpc.js';
import {
  ScmBackendDescribeRequestSchema,
  ScmBackendDescribeResponseSchema,
  ScmDiffCommitRequestSchema,
  ScmDiffCommitResponseSchema,
  ScmDiffFileRequestSchema,
  ScmDiffFileResponseSchema,
  ScmLogListRequestSchema,
  ScmLogListResponseSchema,
  ScmStatusSnapshotRequestSchema,
  ScmStatusSnapshotResponseSchema,
  ScmWorktreesEnrichmentRequestSchema,
  ScmWorktreesEnrichmentResponseSchema,
  type ScmCapabilities,
  type ScmRemoteInfo,
} from './scm.js';
import { ScmBranchListRequestSchema, ScmBranchListResponseSchema } from './scmBranches.js';
import {
  ScmStashListRequestSchema,
  ScmStashListResponseSchema,
  ScmStashShowRequestSchema,
  ScmStashShowResponseSchema,
} from './scmStash.js';

/**
 * Source control in a folder another computer shares with this server (`scm.sharedFolder.read`).
 *
 * On the server a shared folder is a network mount, where git takes minutes over a large repository. The server
 * asks the computer that shares the folder to run the read there instead. A place travels as the folder, named as
 * the computer's settings name it (relative to its home), and a path inside that folder; neither side's absolute
 * paths cross, nor a remote's address that is a path on the computer. Only the reads below are served. Whatever
 * would change the repository or reach past it (pull requests, hosting) is off in a shared folder.
 */
export const SCM_SHARED_FOLDER_READ_METHODS = [
  RPC_METHODS.SCM_BACKEND_DESCRIBE,
  RPC_METHODS.SCM_STATUS_SNAPSHOT,
  RPC_METHODS.SCM_DIFF_FILE,
  RPC_METHODS.SCM_DIFF_COMMIT,
  RPC_METHODS.SCM_LOG_LIST,
  RPC_METHODS.SCM_BRANCH_LIST,
  RPC_METHODS.SCM_STASH_LIST,
  RPC_METHODS.SCM_STASH_SHOW,
  RPC_METHODS.SCM_WORKTREES_ENRICHMENT,
] as const;
export type ScmSharedFolderReadMethod = (typeof SCM_SHARED_FOLDER_READ_METHODS)[number];

export function isScmSharedFolderReadMethod(method: string): method is ScmSharedFolderReadMethod {
  return SCM_SHARED_FOLDER_READ_METHODS.some((read) => read === method);
}

export const ScmSharedFolderReadRequestSchema = z.object({
  /** The shared folder as the computer's settings name it: relative to its home, `/`-separated. */
  folder: z.string().min(1),
  /** Where the read runs: relative to the folder, `/`-separated, `.` for the folder itself. */
  path: z.string().min(1),
  method: z.enum(SCM_SHARED_FOLDER_READ_METHODS),
  /** The method's own request without `cwd`. Its other paths are relative to the folder as well. */
  request: z.record(z.string(), z.unknown()),
});
export type ScmSharedFolderReadRequest = z.infer<typeof ScmSharedFolderReadRequestSchema>;

/** Carries one path across: the path on the other side, or null for a path that does not cross. */
export type ScmSharedFolderPathMap = (path: string) => string | null | Promise<string | null>;

type ScmSharedFolderRead<TRequest, TResponse> = Readonly<{
  request: z.ZodType<TRequest>;
  response: z.ZodType<TResponse>;
  /** Carries the request's paths other than `cwd` across; one that does not cross is left out. */
  mapRequestPaths?: (request: TRequest, mapPath: ScmSharedFolderPathMap) => Promise<TRequest>;
  /** Carries the answer's paths across; null when the answer cannot stand without a path that does not cross. */
  mapResponsePaths?: (response: TResponse, mapPath: ScmSharedFolderPathMap) => Promise<TResponse | null>;
  /** Leaves out of the answer what a shared folder does not offer. */
  restrict?: (response: TResponse) => TResponse;
}>;

function read<TRequest, TResponse>(spec: ScmSharedFolderRead<TRequest, TResponse>) {
  return spec;
}

type ScmCapabilityFlag = {
  [K in keyof ScmCapabilities]-?: NonNullable<ScmCapabilities[K]> extends boolean ? K : never;
}[keyof ScmCapabilities];

/**
 * Each capability in a shared folder: `computer` keeps the computer's answer (a read it serves), `off` turns it
 * off. Every flag is listed, so a new one does not reach a shared folder until it is decided here.
 */
const SHARED_FOLDER_CAPABILITY_FLAGS = {
  readStatus: 'computer',
  readDiffFile: 'computer',
  readDiffCommit: 'computer',
  readLog: 'computer',
  readBranches: 'computer',
  readStash: 'computer',
  writeInclude: 'off',
  writeExclude: 'off',
  writeDiscard: 'off',
  writeCommit: 'off',
  writeCommitPathSelection: 'off',
  writeCommitLineSelection: 'off',
  writeBackout: 'off',
  writeBranchCreate: 'off',
  writeBranchCheckout: 'off',
  writeBranchMerge: 'off',
  writeBranchRebase: 'off',
  writeBranchOperationControl: 'off',
  writeRemoteAdd: 'off',
  writeRemoteSetUrl: 'off',
  writeRemoteRemove: 'off',
  writeRemoteFetch: 'off',
  writeRemotePull: 'off',
  writeRemotePush: 'off',
  writeRemotePublish: 'off',
  writeRepositoryInit: 'off',
  readHostingRepositoryPublishTargets: 'off',
  writeHostingRepositoryPublish: 'off',
  writeStash: 'off',
  readHostingProvider: 'off',
  readPullRequests: 'off',
  writePullRequestCreate: 'off',
  writePullRequestCheckout: 'off',
  writePullRequestPrepareWorktree: 'off',
  writePullRequestRunStacked: 'off',
  worktreeCreate: 'off',
} as const satisfies Record<ScmCapabilityFlag, 'computer' | 'off'>;

const SHARED_FOLDER_OFF_FLAGS = (Object.keys(SHARED_FOLDER_CAPABILITY_FLAGS) as ScmCapabilityFlag[]).filter(
  (flag) => SHARED_FOLDER_CAPABILITY_FLAGS[flag] === 'off',
);

function restrictCapabilities(capabilities: ScmCapabilities): ScmCapabilities {
  const restricted = { ...capabilities };
  for (const flag of SHARED_FOLDER_OFF_FLAGS) restricted[flag] = false;
  return restricted;
}

async function mapPaths(paths: readonly string[], mapPath: ScmSharedFolderPathMap): Promise<string[]> {
  const mapped = await Promise.all(paths.map((path) => mapPath(path)));
  return mapped.filter((path): path is string => path !== null);
}

async function mapEntryPaths<T extends Readonly<{ path: string }>>(
  entries: readonly T[],
  mapPath: ScmSharedFolderPathMap,
): Promise<T[]> {
  const mapped = await Promise.all(
    entries.map(async (entry) => {
      const path = await mapPath(entry.path);
      return path === null ? null : { ...entry, path };
    }),
  );
  return mapped.filter((entry): entry is Awaited<T> => entry !== null);
}

/**
 * Whether git takes a remote's address as a path on the machine itself, by git's own rule: a `file:` URL, or an
 * address with neither a scheme nor a `host:` before its first slash.
 */
function isPathAddress(url: string): boolean {
  if (/^file:/i.test(url)) return true;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) return false;
  const colon = url.indexOf(':');
  const slash = url.indexOf('/');
  return colon === -1 || (slash !== -1 && slash < colon);
}

/** A remote whose address is a path on the computer keeps its name only: the path means nothing on the server. */
function withoutPathAddresses(remote: ScmRemoteInfo): ScmRemoteInfo {
  const { fetchUrl, pushUrl, ...rest } = remote;
  return {
    ...rest,
    ...(fetchUrl === undefined || isPathAddress(fetchUrl) ? {} : { fetchUrl }),
    ...(pushUrl === undefined || isPathAddress(pushUrl) ? {} : { pushUrl }),
  };
}

const SCM_SHARED_FOLDER_READS = {
  [RPC_METHODS.SCM_BACKEND_DESCRIBE]: read({
    request: ScmBackendDescribeRequestSchema,
    response: ScmBackendDescribeResponseSchema,
    restrict: (response) =>
      response.capabilities ? { ...response, capabilities: restrictCapabilities(response.capabilities) } : response,
  }),
  [RPC_METHODS.SCM_STATUS_SNAPSHOT]: read({
    request: ScmStatusSnapshotRequestSchema,
    response: ScmStatusSnapshotResponseSchema,
    mapResponsePaths: async (response, mapPath) => {
      const snapshot = response.snapshot;
      if (!snapshot) return response;
      const rootPath = snapshot.repo.rootPath === null ? null : await mapPath(snapshot.repo.rootPath);
      if (snapshot.repo.rootPath !== null && rootPath === null) return null;
      const worktrees = await mapEntryPaths(snapshot.repo.worktrees, mapPath);
      const remotes = snapshot.repo.remotes.map(withoutPathAddresses);
      // A project key is formed from one side's own paths: the side that asked forms its own.
      return {
        ...response,
        snapshot: { ...snapshot, projectKey: '', repo: { ...snapshot.repo, rootPath, worktrees, remotes } },
      };
    },
    restrict: (response) =>
      response.snapshot
        ? {
            ...response,
            snapshot: {
              ...response.snapshot,
              capabilities: restrictCapabilities(response.snapshot.capabilities),
              hostingProvider: null,
              pullRequest: null,
            },
          }
        : response,
  }),
  [RPC_METHODS.SCM_DIFF_FILE]: read({ request: ScmDiffFileRequestSchema, response: ScmDiffFileResponseSchema }),
  [RPC_METHODS.SCM_DIFF_COMMIT]: read({ request: ScmDiffCommitRequestSchema, response: ScmDiffCommitResponseSchema }),
  [RPC_METHODS.SCM_LOG_LIST]: read({ request: ScmLogListRequestSchema, response: ScmLogListResponseSchema }),
  [RPC_METHODS.SCM_BRANCH_LIST]: read({ request: ScmBranchListRequestSchema, response: ScmBranchListResponseSchema }),
  [RPC_METHODS.SCM_STASH_LIST]: read({ request: ScmStashListRequestSchema, response: ScmStashListResponseSchema }),
  [RPC_METHODS.SCM_STASH_SHOW]: read({ request: ScmStashShowRequestSchema, response: ScmStashShowResponseSchema }),
  [RPC_METHODS.SCM_WORKTREES_ENRICHMENT]: read({
    request: ScmWorktreesEnrichmentRequestSchema,
    response: ScmWorktreesEnrichmentResponseSchema,
    mapRequestPaths: async (request, mapPath) => ({
      ...request,
      worktreePaths: await mapPaths(request.worktreePaths, mapPath),
    }),
    mapResponsePaths: async (response, mapPath) =>
      response.worktrees ? { ...response, worktrees: await mapEntryPaths(response.worktrees, mapPath) } : response,
  }),
} satisfies Record<ScmSharedFolderReadMethod, unknown>;

type ScmSharedFolderReads = typeof SCM_SHARED_FOLDER_READS;
export type ScmSharedFolderReadInnerRequest<M extends ScmSharedFolderReadMethod> = z.infer<ScmSharedFolderReads[M]['request']>;
export type ScmSharedFolderReadResponse<M extends ScmSharedFolderReadMethod> = z.infer<ScmSharedFolderReads[M]['response']>;

function readOf<M extends ScmSharedFolderReadMethod>(
  method: M,
): ScmSharedFolderRead<ScmSharedFolderReadInnerRequest<M>, ScmSharedFolderReadResponse<M>> {
  // Each entry is `read(...)` of its own method's request and response schemas.
  return SCM_SHARED_FOLDER_READS[method] as ScmSharedFolderRead<
    ScmSharedFolderReadInnerRequest<M>,
    ScmSharedFolderReadResponse<M>
  >;
}

export function parseScmSharedFolderInnerRequest<M extends ScmSharedFolderReadMethod>(
  method: M,
  value: unknown,
): ScmSharedFolderReadInnerRequest<M> | null {
  const parsed = readOf(method).request.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function parseScmSharedFolderResponse<M extends ScmSharedFolderReadMethod>(
  method: M,
  value: unknown,
): ScmSharedFolderReadResponse<M> | null {
  const parsed = readOf(method).response.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export async function mapScmSharedFolderRequestPaths<M extends ScmSharedFolderReadMethod>(
  method: M,
  request: ScmSharedFolderReadInnerRequest<M>,
  mapPath: ScmSharedFolderPathMap,
): Promise<ScmSharedFolderReadInnerRequest<M>> {
  const map = readOf(method).mapRequestPaths;
  return map ? map(request, mapPath) : request;
}

export async function mapScmSharedFolderResponsePaths<M extends ScmSharedFolderReadMethod>(
  method: M,
  response: ScmSharedFolderReadResponse<M>,
  mapPath: ScmSharedFolderPathMap,
): Promise<ScmSharedFolderReadResponse<M> | null> {
  const map = readOf(method).mapResponsePaths;
  return map ? map(response, mapPath) : response;
}

export function restrictScmSharedFolderResponse<M extends ScmSharedFolderReadMethod>(
  method: M,
  response: ScmSharedFolderReadResponse<M>,
): ScmSharedFolderReadResponse<M> {
  const restrict = readOf(method).restrict;
  return restrict ? restrict(response) : response;
}
