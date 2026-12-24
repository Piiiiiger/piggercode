import { collectProjectMapTodos, projectMapItemIsBlank } from '@/sync/domains/projectMap/projectMapEdits';
import { projectMapItemText, type ProjectMapNode } from '@/sync/domains/projectMap/projectMapFile';
import { t } from '@/text';

/** What comes along inside a to-do: everything in it that is not finished, empty or left out. */
function whatComesAlong(node: ProjectMapNode, leftOut: ReadonlySet<string>): ReadonlyArray<ProjectMapNode> {
    return node.children.filter((child) => child.kind !== 'done' && !projectMapItemIsBlank(child) && !leftOut.has(child.id));
}

/** How many items come along inside a to-do, at any depth. */
export function countProjectMapPromptItemsInside(node: ProjectMapNode, leftOut: ReadonlySet<string>): number {
    return whatComesAlong(node, leftOut).reduce((sum, child) => sum + 1 + countProjectMapPromptItemsInside(child, leftOut), 0);
}

/**
 * The prompt for what is still to do in one part of the map (or in all of it: the root's id), without the items
 * in `leftOut`. Empty when there is nothing to do. The rules make it, no model does: it says what the map says.
 */
export function buildProjectMapPrompt(params: Readonly<{
    root: ProjectMapNode;
    scopeId: string | null;
    leftOut: ReadonlySet<string>;
    /** What the project is called when its map does not say. */
    folderName: string;
    /** The map's file, absolute, so an agent started anywhere finds the right one. */
    file: string;
}>): string {
    const todos = collectProjectMapTodos(params.root, params.scopeId).filter(({ node }) => !params.leftOut.has(node.id));
    if (todos.length === 0) return '';

    const lines: string[] = [];
    const addNote = (node: ProjectMapNode, indent: string) => {
        for (const line of node.note.split('\n')) if (line.trim()) lines.push(indent + line);
    };
    const addInside = (node: ProjectMapNode, indent: string) => {
        lines.push(`${indent}- ${projectMapItemText(node)}`);
        addNote(node, `${indent}  `);
        for (const child of whatComesAlong(node, params.leftOut)) addInside(child, `${indent}  `);
    };
    for (const [index, { node, trail, nearestPath }] of todos.entries()) {
        lines.push(`${index + 1}. ${[...trail.map((above) => above.name || above.path), node.name].join(' › ')}`);
        if (node.desc) lines.push(`   ${t('projectMap.prompt.whatItShouldBe', { text: node.desc })}`);
        addNote(node, '   ');
        const path = node.path || nearestPath;
        if (path) lines.push(`   ${t('projectMap.prompt.lookHereFirst', { path })}`);
        const inside = whatComesAlong(node, params.leftOut);
        if (inside.length > 0) {
            lines.push(`   ${t('projectMap.prompt.including')}`);
            for (const child of inside) addInside(child, '   ');
        }
        lines.push('');
    }
    return t('projectMap.prompt.todo', {
        project: params.root.name || params.folderName,
        count: todos.length,
        file: params.file,
        items: lines.join('\n'),
    });
}
