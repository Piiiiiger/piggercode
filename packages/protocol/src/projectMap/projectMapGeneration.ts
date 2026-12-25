import { z } from 'zod';

/**
 * Having an AI make the map of a project, on the machine the project is on. There is no session: the machine's daemon
 * runs the AI once, only reading, and writes the file itself. `docs/project-map.md` describes the whole of it.
 *
 * Start, get and stop (`daemon.projectMap.generation.*`) all name the project by its folder and all answer the same:
 * how the last generation in that folder stands, or null when there was none since the daemon started.
 */
export const PROJECT_MAP_AGENT_IDS = ['claude', 'codex', 'agy'] as const;
export const ProjectMapAgentIdSchema = z.enum(PROJECT_MAP_AGENT_IDS);
export type ProjectMapAgentId = z.infer<typeof ProjectMapAgentIdSchema>;

export const ProjectMapGenerationRequestV1Schema = z.object({
  directory: z.string().trim().min(1),
}).strict();
export type ProjectMapGenerationRequestV1 = z.infer<typeof ProjectMapGenerationRequestV1Schema>;

export const ProjectMapGenerationStartRequestV1Schema = ProjectMapGenerationRequestV1Schema.extend({
  agentId: ProjectMapAgentIdSchema,
  /** What the map is written in, as a language tag (`en`, `zh-Hans`). */
  language: z.string().regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/).max(35),
}).strict();
export type ProjectMapGenerationStartRequestV1 = z.infer<typeof ProjectMapGenerationStartRequestV1Schema>;

export const ProjectMapGenerationStopRequestV1Schema = ProjectMapGenerationRequestV1Schema.extend({
  /** The one the user sees: a later one in the same folder goes on. */
  generationId: z.string().min(1),
}).strict();
export type ProjectMapGenerationStopRequestV1 = z.infer<typeof ProjectMapGenerationStopRequestV1Schema>;

export const ProjectMapGenerationV1Schema = z.object({
  generationId: z.string().min(1),
  agentId: ProjectMapAgentIdSchema,
  state: z.enum(['running', 'stopping', 'done', 'stopped', 'failed']),
  /** How long it has been running, or ran. A length, since the clocks of the two devices may differ. */
  elapsedMs: z.number().int().nonnegative(),
  /** What was looked at last: a path inside the project. */
  lookingAt: z.string().min(1).optional(),
  /** Why it failed: one of `PROJECT_MAP_GENERATION_ERROR_CODES`, or one a newer machine knows. Never an error's own text. */
  errorCode: z.string().min(1).optional(),
});
export type ProjectMapGenerationV1 = z.infer<typeof ProjectMapGenerationV1Schema>;

/** Why a map could not be made, or could not be compared with its project. */
export const PROJECT_MAP_GENERATION_ERROR_CODES = {
  /** The request itself was not understood. */
  invalidRequest: 'invalid_request',
  folderGone: 'folder_gone',
  /** The folder is one this machine may not use, or belongs to a computer that does not answer now. */
  folderUnavailable: 'folder_unavailable',
  /** What has changed in the project cannot be told now, as when its source control gives no answer. */
  changesUnreadable: 'changes_unreadable',
  /** There is a map already, and it stays as it is. */
  mapExists: 'map_exists',
  /** The place of the map is a link to somewhere else, where nothing is written. */
  mapElsewhere: 'map_elsewhere',
  /** This machine runs no agents: it only lends its folders to others. */
  agentsNotHosted: 'agents_not_hosted',
  noAccount: 'no_account',
  usageLimit: 'usage_limit',
  /** The AI answered with something else than a map. */
  notAMap: 'not_a_map',
  writeFailed: 'write_failed',
  failed: 'failed',
} as const;
export type ProjectMapGenerationErrorCode =
  (typeof PROJECT_MAP_GENERATION_ERROR_CODES)[keyof typeof PROJECT_MAP_GENERATION_ERROR_CODES];

export const ProjectMapGenerationResponseV1Schema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), generation: ProjectMapGenerationV1Schema.nullable() }),
  /** Nothing was started, looked up or stopped. */
  z.object({ ok: z.literal(false), errorCode: z.string().min(1) }),
]);
export type ProjectMapGenerationResponseV1 = z.infer<typeof ProjectMapGenerationResponseV1Schema>;
