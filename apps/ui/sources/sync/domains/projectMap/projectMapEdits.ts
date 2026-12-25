import type { ProjectMapItemKind, ProjectMapNode } from '@piggercode/protocol';

/** Changes to a project map. Each returns a new map that shares every branch it did not touch. */

export type ProjectMapItemFields = Partial<Pick<ProjectMapNode, 'kind' | 'name' | 'path' | 'desc' | 'note'>>;

export type ProjectMapItemPlace = Readonly<{ node: ProjectMapNode; parent: ProjectMapNode | null; index: number }>;

export function findProjectMapItem(root: ProjectMapNode, id: string): ProjectMapItemPlace | null {
    const trail = projectMapTrail(root, id);
    const node = trail[trail.length - 1];
    if (!node) return null;
    const parent = trail[trail.length - 2] ?? null;
    return { node, parent, index: parent ? parent.children.indexOf(node) : 0 };
}

/** The items from the project down to this one, both included; empty when it is not on the map. */
export function projectMapTrail(root: ProjectMapNode, id: string): ReadonlyArray<ProjectMapNode> {
    if (root.id === id) return [root];
    for (const child of root.children) {
        const rest = projectMapTrail(child, id);
        if (rest.length > 0) return [root, ...rest];
    }
    return [];
}

function changeItem(node: ProjectMapNode, id: string, change: (node: ProjectMapNode) => ProjectMapNode): ProjectMapNode {
    if (node.id === id) return change(node);
    for (const [index, child] of node.children.entries()) {
        const next = changeItem(child, id, change);
        if (next !== child) return { ...node, children: [...node.children.slice(0, index), next, ...node.children.slice(index + 1)] };
    }
    return node;
}

export function updateProjectMapItem(root: ProjectMapNode, id: string, fields: ProjectMapItemFields): ProjectMapNode {
    return changeItem(root, id, (node) => ({ ...node, ...fields }));
}

export function insertProjectMapItem(root: ProjectMapNode, parentId: string, index: number, item: ProjectMapNode): ProjectMapNode {
    return changeItem(root, parentId, (parent) => ({
        ...parent,
        children: [...parent.children.slice(0, index), item, ...parent.children.slice(index)],
    }));
}

const joinText = (above: string, below: string) => [above, below].filter(Boolean).join('\n\n');

/** Takes an item and everything inside it off the map. Text of the file the map does not show stays in the file. */
export function removeProjectMapItem(root: ProjectMapNode, id: string): ProjectMapNode {
    const place = findProjectMapItem(root, id);
    if (!place?.parent) return root;
    const { node, parent, index } = place;
    return changeItem(root, parent.id, (current) => {
        const children = current.children.filter((child) => child !== node);
        if (!node.after) return { ...current, children };
        const above = children[index - 1];
        return above
            ? { ...current, children: children.map((child) => (child === above ? { ...above, after: joinText(above.after, node.after) } : child)) }
            : { ...current, children, desc: joinText(current.desc, node.after) };
    });
}

export function countProjectMapKinds(root: ProjectMapNode): Readonly<Record<ProjectMapItemKind, number>> {
    const counts: Record<ProjectMapItemKind, number> = { have: 0, todo: 0, done: 0 };
    const walk = (node: ProjectMapNode) => {
        for (const child of node.children) {
            counts[child.kind] += 1;
            walk(child);
        }
    };
    walk(root);
    return counts;
}

const ITEM_SAYS = ['kind', 'name', 'path', 'desc', 'note', 'after'] as const satisfies ReadonlyArray<keyof ProjectMapNode>;

function itemsById(root: ProjectMapNode): ReadonlyMap<string, ProjectMapNode> {
    const items = new Map<string, ProjectMapNode>();
    const walk = (node: ProjectMapNode) => {
        for (const child of node.children) {
            items.set(child.id, child);
            walk(child);
        }
    };
    walk(root);
    return items;
}

/** Which items are new on a map or say something else than before, and how many changed, with those that are gone. */
export function projectMapChanges(before: ProjectMapNode, after: ProjectMapNode): Readonly<{ ids: ReadonlySet<string>; count: number }> {
    const was = itemsById(before);
    const is = itemsById(after);
    const ids = new Set([...is].filter(([id, item]) => {
        const old = was.get(id);
        return !old || ITEM_SAYS.some((part) => item[part] !== old[part]);
    }).map(([id]) => id));
    return { ids, count: ids.size + [...was.keys()].filter((id) => !is.has(id)).length };
}

/** How many items there are inside this one, at any depth. */
export function projectMapItemsInside(node: ProjectMapNode): number {
    return node.children.reduce((sum, child) => sum + 1 + projectMapItemsInside(child), 0);
}

export type ProjectMapTodo = Readonly<{
    node: ProjectMapNode;
    /** The items above it, without the project itself. */
    trail: ReadonlyArray<ProjectMapNode>;
    /** The path of the closest item above it that has one. */
    nearestPath: string;
}>;

/** Whether an item is a mark in the list and nothing more, like one whose name is still being typed. */
export function projectMapItemIsBlank(node: ProjectMapNode): boolean {
    return !(node.name || node.path || node.desc || node.note || node.children.length > 0);
}

/**
 * The to-dos of the chosen part (an item, or the whole map for the project's own id), in map order. A to-do
 * inside another to-do comes along with it instead of being listed again. Nothing chosen, nothing collected.
 */
export function collectProjectMapTodos(root: ProjectMapNode, scopeId: string | null): ReadonlyArray<ProjectMapTodo> {
    const found: ProjectMapTodo[] = [];
    const walk = (node: ProjectMapNode, trail: ReadonlyArray<ProjectMapNode>, nearestPath: string, inScope: boolean) => {
        const here = inScope || node.id === scopeId;
        if (here && node.kind === 'todo') {
            if (!projectMapItemIsBlank(node)) found.push({ node, trail, nearestPath });
            return;
        }
        const below = node === root ? trail : [...trail, node];
        for (const child of node.children) walk(child, below, node.path || nearestPath, here);
    };
    if (scopeId !== null) walk(root, [], '', false);
    return found;
}

const leaves = (node: ProjectMapNode): number => (
    node.children.length === 0 ? 1 : node.children.reduce((sum, child) => sum + leaves(child), 0)
);

export type ProjectMapSide = 'left' | 'right';

/**
 * Which side of the project each top branch is on when the map has room on both. The split leaves both sides about
 * equally tall. A branch that was `placed` before keeps its side, so nothing jumps while the map is changed; a new
 * one goes with its neighbour.
 */
export function placeProjectMapBranches(
    root: ProjectMapNode,
    placed: ReadonlyMap<string, ProjectMapSide> = new Map(),
): ReadonlyMap<string, ProjectMapSide> {
    const { children } = root;
    const known = children.filter((child) => placed.has(child.id)).length;
    if (known === children.length) return placed;
    const next = new Map(placed);
    if (known > 0) {
        for (const [index, { id }] of children.entries()) {
            if (next.has(id)) continue;
            const neighbour = children[index - 1] ?? children[index + 1];
            next.set(id, (neighbour && next.get(neighbour.id)) ?? 'right');
        }
        return next;
    }
    const total = leaves(root);
    let best = { gap: Number.POSITIVE_INFINITY, rightCount: children.length };
    let right = 0;
    for (const [index, child] of children.entries()) {
        right += leaves(child);
        const gap = Math.abs(total - 2 * right);
        if (gap < best.gap) best = { gap, rightCount: index + 1 };
    }
    for (const [index, { id }] of children.entries()) next.set(id, index < best.rightCount ? 'right' : 'left');
    return next;
}
