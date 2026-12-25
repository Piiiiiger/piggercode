import { z } from 'zod';

import { ProjectMapGenerationRequestV1Schema } from './projectMapGeneration.js';

/**
 * Keeping the map of a project right while the project changes (`daemon.projectMap.update.*`). The machine's daemon finds
 * out what has changed since the map was last right, which takes no AI, and only when something has it asks one small
 * question. It answers with the map as it should be and writes nothing: the app saves the map and then says that it took
 * the update. `docs/project-map.md` describes the whole of it.
 */
export const ProjectMapUpdateGetRequestV1Schema = ProjectMapGenerationRequestV1Schema.extend({
  /** The map as its file says it now. */
  text: z.string().min(1),
}).strict();
export type ProjectMapUpdateGetRequestV1 = z.infer<typeof ProjectMapUpdateGetRequestV1Schema>;

export const ProjectMapUpdateTakenRequestV1Schema = ProjectMapGenerationRequestV1Schema.extend({
  updateId: z.string().min(1),
}).strict();
export type ProjectMapUpdateTakenRequestV1 = z.infer<typeof ProjectMapUpdateTakenRequestV1Schema>;

/** How long the app waits for an update: the machine looks through the project, which may be a shared folder, and then asks. */
export const PROJECT_MAP_UPDATE_TIMEOUT_MS = 180_000;

export const ProjectMapUpdateResponseV1Schema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    /** Null when the map is right as it is. */
    update: z.object({ updateId: z.string().min(1), text: z.string().min(1) }).nullable(),
  }),
  /** Why the map could not be compared: one of `PROJECT_MAP_GENERATION_ERROR_CODES`, or one a newer machine knows. */
  z.object({ ok: z.literal(false), errorCode: z.string().min(1) }),
]);
export type ProjectMapUpdateResponseV1 = z.infer<typeof ProjectMapUpdateResponseV1Schema>;
