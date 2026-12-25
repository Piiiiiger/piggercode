import {
  PROJECT_MAP_FOLDER,
  createProjectMapItem,
  projectMapReadsBackTheSame,
  type ProjectMapDoc,
  type ProjectMapNode,
} from '@piggercode/protocol';

import type { ProjectChanges } from './projectChanges';
import { pathInProject } from './projectMapAnswer';

/** The project itself is level 0; the maps go down to here, and an update does not go further. */
const MAX_LEVEL = 3;

type Placed = Readonly<{ item: ProjectMapNode; depth: number; parents: readonly ProjectMapNode[] }>;

/** The item and all below it in the order of the file: the numbers the question gives them. */
export function itemsInOrder(item: ProjectMapNode, parents: readonly ProjectMapNode[] = []): Placed[] {
  return [
    { item, depth: parents.length, parents },
    ...item.children.flatMap((child) => itemsInOrder(child, [...parents, item])),
  ];
}

/** The tree with one item made anew, or taken out when `make` gives null. */
function withItem(node: ProjectMapNode, id: string, make: (item: ProjectMapNode) => ProjectMapNode | null): ProjectMapNode | null {
  if (node.id === id) return make(node);
  const children = node.children.map((child) => withItem(child, id, make));
  if (children.every((child, at) => child === node.children[at])) return node;
  return { ...node, children: children.filter((child): child is ProjectMapNode => child !== null) };
}

const isIn = (folder: string, path: string): boolean => path === folder || path.startsWith(`${folder}/`);

/** Whether a change is at the path or below it, or took or brought the folder it is in. */
const isAt = (path: string) => (changed: string): boolean => isIn(path, changed) || isIn(changed, path);

const pathOf = (item: ProjectMapNode): string | null => (item.path ? pathInProject(item.path) : null);

/** To-dos, what was ticked off, and notes are the user's own words. */
function hasWordsOfTheUser(item: ProjectMapNode): boolean {
  return item.kind !== 'have' || Boolean(item.note || item.after) || item.children.some(hasWordsOfTheUser);
}

/** One line that cannot be taken for the marks the file is written with. */
const asName = (text: string): string => text.replace(/[`：]|:(?=\s|$)|^\s*\[[ xX]?\]/g, ' ').replace(/\s+/g, ' ').trim();
const asPath = (text: string): string | null => pathInProject(text.replace(/`/g, '').trim() || '.');

const LINE = /^[\s`*-]*(ADD|MOVE|TEXT|DELETE)\s+(\d+)\s*(?:\|(.*))?$/;

/**
 * The map with what the answer says of it, as far as the project bears it out: whatever the AI says, no word of the user
 * is changed, nothing is taken off that is still there, and nothing is put on that is not. The same map when nothing is
 * left to change; null when the answer is none.
 */
export async function applyUpdateAnswer(params: Readonly<{
  map: ProjectMapDoc;
  answer: string;
  changes: ProjectChanges;
  /** Whether the project has something at the path now. Fails when that cannot be told. */
  isThere: (path: string) => Promise<boolean>;
}>): Promise<ProjectMapDoc | null> {
  const { changes, isThere } = params;
  const lines = params.answer.split(/\r\n?|\n/).map((line) => LINE.exec(line)).filter((line) => line !== null);
  if (lines.length === 0) return /^\W*NOTHING\b/m.test(params.answer) ? params.map : null;

  const numbered = itemsInOrder(params.map.root).map(({ item }) => item.id);
  let map = params.map;
  const find = (id: string | undefined): Placed | undefined => itemsInOrder(map.root).find(({ item }) => item.id === id);
  const change = (id: string, make: (item: ProjectMapNode) => ProjectMapNode | null): void => {
    const root = withItem(map.root, id, make);
    if (root && projectMapReadsBackTheSame({ ...map, root })) map = { ...map, root };
  };
  const hasItem = (path: string): boolean => itemsInOrder(map.root).some(({ item }) => pathOf(item) === path);
  /** The changes took what was at the path, and nothing is there now. */
  const isGone = async (path: string): Promise<boolean> => changes.deleted.some(isAt(path)) && !await isThere(path);
  /** The changes brought something to the path, and it is there. */
  const isNew = async (path: string): Promise<boolean> => (
    !isIn(PROJECT_MAP_FOLDER, path) && changes.added.some(isAt(path)) && await isThere(path)
  );

  const add = async (inside: Placed, [name = '', where = '', ...about]: readonly string[]): Promise<void> => {
    const path = asPath(where);
    if (!asName(name) || !path || hasItem(path) || !await isNew(path)) return;
    // Nothing goes into a to-do or what was ticked off.
    const wayTo = ({ item, parents }: Placed): ProjectMapNode[] => [...parents, item];
    const bears = (way: readonly ProjectMapNode[]): boolean => way.every(({ kind }) => kind === 'have');
    let way = wayTo(inside);
    while (!bears(way)) way.pop();
    if (way.length === 1) {
      // Left at the top, though its folder may belong to a part that is on the map.
      const around = itemsInOrder(map.root)
        .filter((placed) => pathOf(placed.item) && isIn(pathOf(placed.item)!, path) && bears(wayTo(placed)))
        .sort((a, b) => pathOf(b.item)!.length - pathOf(a.item)!.length)[0];
      if (around) way = wayTo(around);
    }
    const parent = way.slice(0, MAX_LEVEL).at(-1)!;
    const item = createProjectMapItem({ name: asName(name), path, desc: about.join(' | ') });
    change(parent.id, (it) => ({ ...it, children: [...it.children, item] }));
  };

  const move = async (item: ProjectMapNode, from: string, to: string | null): Promise<void> => {
    if (!to || hasItem(to) || !await isGone(from) || !await isNew(to)) return;
    change(item.id, (it) => ({ ...it, path: to }));
    // What lies inside went along.
    for (const { item: other } of itemsInOrder(map.root)) {
      const path = pathOf(other);
      if (other.kind !== 'have' || !path?.startsWith(`${from}/`)) continue;
      const there = `${to}${path.slice(from.length)}`;
      if (!hasItem(there) && !await isThere(path) && await isThere(there)) change(other.id, (it) => ({ ...it, path: there }));
    }
  };

  const remove = async (item: ProjectMapNode): Promise<void> => {
    if (hasWordsOfTheUser(item)) return;
    for (const { item: part } of itemsInOrder(item)) {
      const path = pathOf(part);
      if (path && !await isGone(path)) return;
    }
    change(item.id, () => null);
  };

  for (const [, verb, number, rest = ''] of lines) {
    const placed = find(numbered[Number(number)]);
    if (!placed) continue;
    const { item } = placed;
    const fields = rest.split('|').map((field) => field.trim());
    if (verb === 'ADD') {
      await add(placed, fields);
      continue;
    }
    // Without a place in the project there is nothing to hold the answer against.
    const path = pathOf(item);
    if (!path || item.kind !== 'have') continue;
    if (verb === 'MOVE') await move(item, path, asPath(fields[0]!));
    else if (verb === 'DELETE') await remove(item);
    else if (fields.join('') && [...changes.added, ...changes.deleted, ...changes.modified].some(isAt(path))) {
      change(item.id, (it) => ({ ...it, desc: fields.join(' | ') }));
    }
  }
  return map;
}
