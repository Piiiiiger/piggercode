import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { z } from 'zod';

import { configuration } from '@/configuration';
import { filesystemPathComparisonKey } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { logger } from '@/ui/logger';
import { writeJsonAtomic } from '@/utils/fs/writeJsonAtomic';

/**
 * How a project stood when its map was last right: what to compare it with the next time. What Git said and which names
 * there were are kept side by side, and each is compared only with its own kind, so a time when Git gives no answer
 * loses nothing of what is to be compared once it does.
 */
const ProjectMapBaseSchema = z.object({
  git: z.object({
    /** The commit; null before the first one. */
    head: z.string().nullable(),
    /** The files that were there and not in that commit, and those of the commit that were gone. */
    added: z.array(z.string()),
    deleted: z.array(z.string()),
  }).optional(),
  names: z.array(z.object({ path: z.string(), names: z.array(z.string()) })).optional(),
});
export type ProjectMapBase = Readonly<z.infer<typeof ProjectMapBaseSchema>>;

/** The daemon's own files for project maps; none of them is in a project. */
export function projectMapStateFolder(): string {
  return join(configuration.activeServerDir, 'daemon', 'project-maps');
}

function baseFile(folder: string): string {
  const name = createHash('sha256').update(filesystemPathComparisonKey(folder)).digest('hex').slice(0, 32);
  return join(projectMapStateFolder(), `${name}.json`);
}

/** Empty when nothing is recorded for the folder. */
export async function readProjectMapBase(folder: string): Promise<ProjectMapBase> {
  let text: string;
  try {
    text = await readFile(baseFile(folder), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
  try {
    return ProjectMapBaseSchema.parse(JSON.parse(text));
  } catch {
    logger.infoFile('[project-map] What a project was compared with cannot be read: it is recorded anew');
    return {};
  }
}

export async function writeProjectMapBase(folder: string, base: ProjectMapBase): Promise<void> {
  await writeJsonAtomic(baseFile(folder), base);
}
