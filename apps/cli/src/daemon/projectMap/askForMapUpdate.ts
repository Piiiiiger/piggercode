import { mkdir } from 'node:fs/promises';

import { projectMapItemText, type ProjectMapDoc } from '@piggercode/protocol';

import { askOnce } from './askOnce';
import type { ProjectChanges } from './projectChanges';
import { projectMapStateFolder } from './projectMapBase';
import { itemsInOrder } from './projectMapUpdateAnswer';

/** What the question shows of the changes: enough to see a new part, however much was changed. */
const MAX_NAMES_PER_FOLDER = 8;
const MAX_FOLDERS = 60;
const MAX_TITLE_LENGTH = 200;

/** The map with a number before each line, which the answer names it by; 0 is the project itself. */
function numberedOutline({ root }: ProjectMapDoc): string {
  return itemsInOrder(root).map(({ item, depth }, number) => {
    if (item === root) return `0 ${projectMapItemText({ ...root, desc: root.desc.replace(/\s*\n\s*/g, ' ') })}`;
    const box = item.kind === 'todo' ? '[ ] ' : item.kind === 'done' ? '[x] ' : '';
    return `${number} ${'  '.repeat(depth - 1)}- ${box}${projectMapItemText(item)}`;
  }).join('\n');
}

function byFolder(paths: readonly string[]): string {
  const folders = new Map<string, string[]>();
  for (const path of [...paths].sort()) {
    const nameAt = path.lastIndexOf('/') + 1;
    const folder = path.slice(0, nameAt) || './';
    folders.set(folder, [...(folders.get(folder) ?? []), path.slice(nameAt)]);
  }
  const lines = [...folders].slice(0, MAX_FOLDERS).map(([folder, names]) => (
    `${folder}: ${names.slice(0, MAX_NAMES_PER_FOLDER).join(', ')}${names.length > MAX_NAMES_PER_FOLDER ? `, and ${names.length - MAX_NAMES_PER_FOLDER} more` : ''}`
  ));
  return [...lines, ...(folders.size > MAX_FOLDERS ? [`and ${folders.size - MAX_FOLDERS} more folders`] : [])].join('\n');
}

export function mapUpdateQuestion(map: ProjectMapDoc, changes: ProjectChanges): string {
  const part = (title: string, lines: string): string => (lines ? `\n\n${title}:\n${lines}` : '');
  return `Below is the map of a project, an outline with a line for each of its parts, and what has changed in the project since the map was last compared with it. Say what has to change on the map so that it is right again.

Answer with these lines and nothing else:
ADD <number of the line it belongs inside> | <name> | <path> | <what this part is for>
MOVE <number> | <new path>
TEXT <number> | <what this part is for>
DELETE <number>
Or answer only: NOTHING

NOTHING is the usual answer: the map names the parts of the project and what they are for, not its files, so most changes change nothing on it.

- ADD: only for a new part of its own that somebody who does not read code should know about, with the path of its new folder or file. Not for a piece of a part that is on the map already, tests, or small helpers. It belongs inside the part that is responsible for it, which is mostly the one whose path its own path begins with; 0 is for a part that belongs to none. At most 3 levels.
- MOVE: the part is still there, in another place.
- TEXT: only when what the line says is not true any more.
- DELETE: the part is gone.
- Lines with [ ] or [x] are the user's: never change them. When one of them speaks of the new part, do not add it again.
- Write like the map, in its language: a short name, and one plain sentence on what the part is for. Say only what the names and commits below show.

The map:
${numberedOutline(map)}${
  part('Commits, the newest first', changes.commits.map((title) => `- ${title.slice(0, MAX_TITLE_LENGTH)}`).join('\n'))}${
  part('New files', byFolder(changes.added))}${
  part('Deleted files', byFolder(changes.deleted))}${
  part('Changed files', byFolder(changes.modified))}
`;
}

/**
 * Asks what has to change on a map. The question says everything itself and is asked once, so the smallest model gets
 * nothing else to read and nothing is kept in a prompt cache for a next time.
 */
export async function askForMapUpdate(params: Readonly<{
  map: ProjectMapDoc;
  changes: ProjectChanges;
  signal: AbortSignal;
}>): Promise<string> {
  // Away from the project: no file of it is to come along.
  const cwd = projectMapStateFolder();
  await mkdir(cwd, { recursive: true });
  return await askOnce({
    cwd,
    agentId: 'claude',
    modelId: 'haiku',
    permissionMode: 'no_tools',
    prompt: mapUpdateQuestion(params.map, params.changes),
    start: { standsAlone: true, promptCache: 'none' },
    signal: params.signal,
  });
}
