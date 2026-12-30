import { z } from 'zod';

/**
 * A search in a folder another computer shares with this server (`sharedFolder.search`), for a run that may only look.
 *
 * On the server a shared folder is a network mount, where a search takes minutes. The computer that shares the folder
 * searches it instead. A place travels as in `scmSharedFolder.ts`: the folder as the computer's settings name it, and
 * paths inside it. What the agent asked for travels as the fields below, never as options of the search program.
 */
const searchedPlace = {
  /** The file or folder to look in: relative to the project, `/`-separated, `.` for all of it. */
  in: z.string().min(1),
  /** Which files, written as in a .gitignore, where a `!` leaves files out; empty for all. */
  globs: z.array(z.string().min(1)),
  /** What the agent may not read: from the project, in the same notation, each with all that is below it. It overrules `globs`. */
  leaveOut: z.array(z.string().min(1)),
};

export const SharedFolderSearchSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('text'),
    /** A regular expression, or with `literal` the text itself. */
    pattern: z.string().min(1),
    literal: z.boolean().optional(),
    ignoreCase: z.boolean().optional(),
    /** Lines to show around each match. */
    context: z.number().int().min(0).optional(),
    /** Only the names of the files that match. */
    filesOnly: z.boolean().optional(),
    ...searchedPlace,
  }),
  z.object({ kind: z.literal('files'), ...searchedPlace }),
]);
export type SharedFolderSearch = z.infer<typeof SharedFolderSearchSchema>;

export const SharedFolderSearchRequestSchema = z.object({
  /** The shared folder as the computer's settings name it: relative to its home, `/`-separated. */
  folder: z.string().min(1),
  /** The project, which the search does not leave: relative to the folder, `/`-separated, `.` for the folder itself. */
  path: z.string().min(1),
  search: SharedFolderSearchSchema,
});
export type SharedFolderSearchRequest = z.infer<typeof SharedFolderSearchRequestSchema>;

export const SharedFolderSearchResponseSchema = z.discriminatedUnion('success', [
  /** What was found, as the agent reads it: paths from the project, and a note when it is not all there is. */
  z.object({ success: z.literal(true), text: z.string() }),
  z.object({ success: z.literal(false), error: z.string() }),
]);
export type SharedFolderSearchResponse = z.infer<typeof SharedFolderSearchResponseSchema>;
