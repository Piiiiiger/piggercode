import { describe, expect, it } from 'vitest';

import {
    collectProjectMapTodos,
    countProjectMapKinds,
    findProjectMapItem,
    insertProjectMapItem,
    placeProjectMapBranches,
    projectMapChanges,
    projectMapItemsInside,
    projectMapTrail,
    removeProjectMapItem,
    updateProjectMapItem,
} from './projectMapEdits';
import { createProjectMapItem, parseProjectMap, serializeProjectMap, type ProjectMapNode } from '@piggercode/protocol';

const read = (text: string) => parseProjectMap(text).root;
const write = (root: ProjectMapNode) => serializeProjectMap({ root, comments: [] });
const byName = (root: ProjectMapNode, name: string): ProjectMapNode => {
    const walk = (node: ProjectMapNode): ProjectMapNode | null => (
        node.name === name ? node : node.children.map(walk).find(Boolean) ?? null
    );
    const found = walk(root);
    if (!found) throw new Error(`no item ${name}`);
    return found;
};

const FILE = '# A\n\n- 甲\n  - 甲一\n    - 甲一一\n  - 甲二\n- 乙\n';

describe('editing the project map', () => {
    it('finds an item, its parent and the way to it', () => {
        const root = read(FILE);
        const deep = byName(root, '甲一一');
        expect(findProjectMapItem(root, deep.id)).toMatchObject({ node: deep, parent: { name: '甲一' }, index: 0 });
        expect(findProjectMapItem(root, root.id)).toMatchObject({ node: root, parent: null });
        expect(findProjectMapItem(root, 'nowhere')).toBeNull();
        expect(projectMapTrail(root, deep.id).map((node) => node.name)).toEqual(['A', '甲', '甲一', '甲一一']);
        expect(projectMapTrail(root, 'nowhere')).toEqual([]);
    });

    it('changes one item and leaves every other branch the very same object', () => {
        const root = read(FILE);
        const next = updateProjectMapItem(root, byName(root, '甲二').id, { kind: 'todo', desc: '要做' });
        expect(write(next)).toBe('# A\n\n- 甲\n  - 甲一\n    - 甲一一\n  - [ ] 甲二：要做\n- 乙\n');
        expect(next.children[1]).toBe(root.children[1]);
        expect(next.children[0]!.children[0]).toBe(root.children[0]!.children[0]);
        expect(updateProjectMapItem(root, 'nowhere', { name: 'x' })).toBe(root);
    });

    it('adds an item inside another at a given place', () => {
        const root = read(FILE);
        const item = createProjectMapItem({ kind: 'todo', name: '新' });
        expect(write(insertProjectMapItem(root, byName(root, '甲').id, 1, item)))
            .toBe('# A\n\n- 甲\n  - 甲一\n    - 甲一一\n  - [ ] 新\n  - 甲二\n- 乙\n');
        expect(write(insertProjectMapItem(root, root.id, 2, item)))
            .toBe('# A\n\n- 甲\n  - 甲一\n    - 甲一一\n  - 甲二\n- 乙\n- [ ] 新\n');
    });

    it('removes an item with what is inside it, never the project itself', () => {
        const root = read(FILE);
        expect(write(removeProjectMapItem(root, byName(root, '甲一').id))).toBe('# A\n\n- 甲\n  - 甲二\n- 乙\n');
        expect(removeProjectMapItem(root, root.id)).toBe(root);
    });

    it('keeps the text below a branch in the file when the branch is taken off the map', () => {
        const root = read('# A\n\n说明\n\n- 甲\n\n第一段\n\n- 乙\n\n第二段\n\n- 丙\n');
        expect(write(removeProjectMapItem(root, byName(root, '乙').id)))
            .toBe('# A\n\n说明\n\n- 甲\n\n第一段\n\n第二段\n\n- 丙\n');
        expect(write(removeProjectMapItem(root, byName(root, '甲').id)))
            .toBe('# A\n\n说明\n\n第一段\n\n- 乙\n\n第二段\n\n- 丙\n');
    });

    it('tells what differs on a changed map: every new or reworded item, and how many with those that are gone', () => {
        const root = read(FILE);
        const changed = (now: ProjectMapNode) => {
            const { ids, count } = projectMapChanges(root, now);
            return { items: [...ids].map((id) => findProjectMapItem(now, id)?.node.name), count };
        };
        expect(changed(root)).toEqual({ items: [], count: 0 });

        const reworded = updateProjectMapItem(root, byName(root, '甲一一').id, { desc: '新的说明' });
        expect(changed(reworded)).toEqual({ items: ['甲一一'], count: 1 });
        expect(changed(insertProjectMapItem(root, root.id, 0, createProjectMapItem({ name: '丙' })))).toEqual({ items: ['丙'], count: 1 });
        // An item that is gone is counted with what was inside it, and cannot be marked.
        expect(changed(removeProjectMapItem(reworded, byName(root, '甲一').id))).toEqual({ items: [], count: 2 });
    });

    it('counts items by kind and inside one item', () => {
        const root = read('# A\n\n- 甲\n  - [ ] 乙\n    - [x] 丙\n- [ ] 丁\n');
        expect(countProjectMapKinds(root)).toEqual({ have: 1, todo: 2, done: 1 });
        expect(projectMapItemsInside(byName(root, '甲'))).toBe(2);
    });

    it('collects the to-dos of the chosen part, a to-do inside another one coming along with it', () => {
        const root = read('# A\n\n- 甲 `src/a`\n  - 甲一\n    - [ ] 乙\n      - [ ] 乙一\n- [ ] 丁 `src/d`\n- [x] 戊\n');
        const all = collectProjectMapTodos(root, root.id);
        expect(all.map((todo) => [todo.node.name, todo.trail.map((node) => node.name), todo.nearestPath])).toEqual([
            ['乙', ['甲', '甲一'], 'src/a'],
            ['丁', [], ''],
        ]);
        expect(collectProjectMapTodos(root, byName(root, '乙一').id).map((todo) => todo.node.name)).toEqual(['乙一']);
        expect(collectProjectMapTodos(root, byName(root, '戊').id)).toEqual([]);
        expect(collectProjectMapTodos(root, null)).toEqual([]);
        // One that says nothing yet is nothing to do.
        const empty = read('# A\n\n- [ ] \n- [ ]\n  备注\n');
        expect(collectProjectMapTodos(empty, empty.id).map((todo) => todo.node.note)).toEqual(['备注']);
    });

    it('splits the top branches so both sides are about equally tall', () => {
        const root = read('# A\n\n- 甲\n  - 1\n  - 2\n  - 3\n  - 4\n- 乙\n- 丙\n  - 5\n  - 6\n- 丁\n');
        const sides = placeProjectMapBranches(root);
        const on = (from: ProjectMapNode, side: string, placed = placeProjectMapBranches(from)) => (
            from.children.filter((node) => placed.get(node.id) === side).map((node) => node.name)
        );
        expect(on(root, 'right')).toEqual(['甲']);
        expect(on(root, 'left')).toEqual(['乙', '丙', '丁']);
        expect(on(read('# A\n\n- 甲\n'), 'right')).toEqual(['甲']);

        // Nothing jumps when the map grows: a new branch goes with its neighbour.
        const add = (from: ProjectMapNode, index: number, name: string) => insertProjectMapItem(from, from.id, index, createProjectMapItem({ name }));
        const grown = add(add(add(root, 4, '戊'), 1, '甲甲'), 0, '最前');
        const placed = placeProjectMapBranches(grown, sides);
        expect(on(grown, 'right', placed)).toEqual(['最前', '甲', '甲甲']);
        expect(on(grown, 'left', placed)).toEqual(['乙', '丙', '丁', '戊']);
        expect(placeProjectMapBranches(grown, placed)).toBe(placed);
    });
});
