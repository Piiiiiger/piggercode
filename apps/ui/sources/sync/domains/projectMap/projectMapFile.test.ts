import { describe, expect, it } from 'vitest';

import {
    asProjectMapFileSays,
    createProjectMapItem,
    keepProjectMapIds,
    linesOffTheProjectMap,
    parseProjectMap,
    planProjectMapIgnoreLines,
    projectMapFilePath,
    projectMapIgnoreFilePath,
    projectMapCanBeEdited,
    projectMapReadsBackTheSame,
    projectMapStillSays,
    serializeProjectMap,
    type ProjectMapDoc,
    type ProjectMapNode,
} from './projectMapFile';

const rewrite = (text: string) => serializeProjectMap(parseProjectMap(text));
const names = (node: ProjectMapNode) => node.children.map((child) => child.name);

/** mulberry32: small, repeatable, and well spread (a plain LCG repeats its low bits). */
function randomFrom(start: number): (n: number) => number {
    let seed = start;
    return (n) => {
        seed = (seed + 0x6D2B79F5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) % n;
    };
}

describe('the project map file', () => {
    it('is written back byte for byte when it already has the canonical form', () => {
        const file = [
            '# 小工具',
            '',
            '把照片按日期归档的小工具。',
            '',
            '<!-- 骨架生成于 2026-12-24，对应提交 abc1234 -->',
            '',
            '- 读照片 `src/read`：找出文件夹里的照片',
            '  - 读日期 `src/read/date.ts`：从照片里取拍摄日期',
            '  - [ ] 视频也认：和照片一样归档',
            '',
            '    先只认 mp4 和 mov。',
            '    - [ ] 没有日期的放到「未知」',
            '- [x] 搬文件 `src/move.ts`：按年月建文件夹再搬',
            '',
            '下面这张表不在图上。',
            '',
            '| a | b |',
            '',
            '- 界面 `src/ui`',
            '',
        ].join('\n');
        expect(rewrite(file)).toBe(file);
        expect(projectMapReadsBackTheSame(parseProjectMap(file))).toBe(true);
    });

    it('reads kinds, paths, text, notes and nesting', () => {
        const { root } = parseProjectMap('# A\n\n说明\n\n- 甲 `src/a`：管甲\n  - [ ] 乙：做乙\n\n    备注一\n    备注二\n    - [x] 丙\n- 丁\n');
        expect([root.name, root.desc]).toEqual(['A', '说明']);
        const [first, second] = root.children;
        expect(first).toMatchObject({ name: '甲', path: 'src/a', desc: '管甲', kind: 'have' });
        expect(first!.children[0]).toMatchObject({ name: '乙', desc: '做乙', note: '备注一\n备注二', kind: 'todo' });
        expect(first!.children[0]!.children[0]).toMatchObject({ name: '丙', kind: 'done' });
        expect(second!.name).toBe('丁');
    });

    it.each([
        '# A\n- 甲 `src/a`: 管甲\n    - [X] 乙: 做乙\n\n\n- 丁',
        '# A\r\n\r\n* 甲 `src/a` — 管甲\r\n\t* [x] 乙：做乙\r\n* 丁\r\n',
        '\uFEFF# A\n\n+ 甲 `src/a`：管甲\n   + [x]  乙：做乙\n+ 丁\n\n\n',
    ])('gives the same map for small differences in how an agent writes the list (%#)', (messy) => {
        expect(rewrite(messy)).toBe('# A\n\n- 甲 `src/a`：管甲\n  - [x] 乙：做乙\n- 丁\n');
    });

    it('takes a path only right after the name, not one the description ends with', () => {
        const { root } = parseProjectMap('# A\n\n- 甲：默认值在 `config.json`\n- 乙 `src/b`：读 `config.json`\n- 丙 `src/c`\n');
        expect(root.children).toMatchObject([
            { name: '甲', path: '', desc: '默认值在 `config.json`' },
            { name: '乙', path: 'src/b', desc: '读 `config.json`' },
            { name: '丙', path: 'src/c', desc: '' },
        ]);
    });

    it('does not take times, links or code blocks for descriptions or items', () => {
        const { root } = parseProjectMap('# A\n\n- 8:30 开会\n- 看 https://example.com/a\n- 甲\n\n  ```yaml\n  - a: 1\n      b: 2\n  ```\n- 乙\n');
        expect(names(root)).toEqual(['8:30 开会', '看 https://example.com/a', '甲', '乙']);
        expect(root.children[2]!.note).toBe('```yaml\n- a: 1\n    b: 2\n```');
    });

    it('keeps text the map cannot show where it is, and later branches on the map', () => {
        const file = '# A\n\n- 甲\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n## 别的\n\n- 乙\n';
        const doc = parseProjectMap(file);
        expect(names(doc.root)).toEqual(['甲', '乙']);
        expect(linesOffTheProjectMap(doc)).toBe(4);
        expect(serializeProjectMap(doc)).toBe(file);
    });

    it('leaves text between two branches where it is, also its indented lines', () => {
        const file = '# A\n\n- 甲\n  - 甲一\n\n一段话。\n\n    缩进的一行\n\n- 乙\n\n  乙的备注\n';
        const { root, comments } = parseProjectMap(file);
        expect(root.children[0]!.children[0]!.note).toBe('');
        expect(root.children[1]!.note).toBe('乙的备注');
        expect(serializeProjectMap({ root, comments })).toBe(file);
    });

    it('may be changed on the map when it is written in any of the usual ways', () => {
        const usual = {
            comment: '# A\n<!-- 骨架生成于 2026-12-24 -->\n一句话。\n\n- 甲\n',
            'other marks and wide steps': '# A\n\n* 甲: 管甲\n    + 甲一 `a/b` — 管一\n        - [X] 深处\n',
            tabs: '# A\r\n\r\n- 甲\r\n\t- 甲一\r\n\t\t- 甲二',
            'sections and a table': '# A\n\n## 前台\n- 甲\n- 乙\n\n## 后台\n\n| a | b |\n|---|---|\n\n- 丙\n  - 丙一\n',
            'notes with a list of steps and code': '# A\n\n- **甲** `a`：管甲\n\n  1. 先\n  2. 后\n\n  ```sh\n  - x\n  ```\n  - 甲一\n\n\n- 乙\n',
            'no title': '一句话。\n\n- 甲\n',
        };
        const refused = Object.entries(usual).filter(([, text]) => !projectMapCanBeEdited(text, parseProjectMap(text)));
        expect(refused).toEqual([]);
    });

    it('may not when that would change or move something else in the file', () => {
        const unusual = {
            'a code block that is never closed': '# A\n\n- 甲\n\n  ```\n  x\n\n- 乙\n',
            'text in the middle of a branch': '# A\n\n- 甲\n  - 甲一\n\n一段话。\n\n  - 甲二\n',
            'a paragraph between two inner lists': '# A\n\n- 甲\n  - 甲一\n\n  甲的第二段\n\n  - 甲二\n',
            'a heading in a branch that differs from what follows only in its marks': '# A\n\n- 甲\n  - 甲一\n\n## C++\n\n  - C#\n',
            'a line across a branch': '# A\n\n- 甲\n  - 甲一\n\n---\n\n  - 甲二\n',
            'something above the title': '---\nowner: me\n---\n# A\n\n- 甲\n',
        };
        const allowed = Object.entries(unusual).filter(([, text]) => projectMapCanBeEdited(text, parseProjectMap(text)));
        expect(allowed).toEqual([]);
    });

    it('adds no title to a file without one', () => {
        expect(rewrite('- 甲\n- 乙\n')).toBe('- 甲\n- 乙\n');
        expect(projectMapReadsBackTheSame(parseProjectMap('一句话。\n\n- 甲\n'))).toBe(true);
    });

    it('shows what is typed on the map the way the file will say it', () => {
        const { root, comments } = parseProjectMap('# A\n');
        const typed = createProjectMapItem({ kind: 'todo', name: '<b>x</b>', desc: '用 a: b', note: '第一行\n\n- 看着像条目\n第三行' });
        const again = asProjectMapFileSays({ root: { ...root, children: [typed] }, comments });
        expect(again.root.children[0]).toMatchObject({ id: typed.id, name: '<b>x</b>', desc: '用 a: b', note: '第一行' });
        expect(again.root.children[0]!.children.map((child) => [child.name, child.note])).toEqual([['看着像条目', '第三行']]);
        expect(projectMapReadsBackTheSame(again)).toBe(true);
    });

    it('loses no word of any file, and a second save changes nothing', () => {
        const random = randomFrom(20261224);
        const words = ['甲', '乙乙', 'src/a.ts', '`p/q`', '：', ': ', '管这块', '- ', '[ ] ', '[x] ', '# ', '## ', '```', '|', 'a:b', '<b>', '—', '1. ', '<!-- c -->', '**粗**'];
        // Not compared: spacing, list marks, the separators, and the end mark added to an open code block.
        const inOrder = (text: string) => text.replace(/[\s:：—–\-*+#`]/g, '').replace(/\[X\]/g, '[x]');
        const characters = (text: string) => [...inOrder(text)].sort().join('');
        const wrong: string[] = [];
        for (let i = 0; i < 5000; i += 1) {
            const lines = Array.from({ length: 1 + random(12) }, () => (random(4) === 0
                ? ''
                : ' '.repeat(random(7)) + (random(3) ? '- ' : '') + Array.from({ length: random(4) }, () => words[random(words.length)]).join(random(2) ? ' ' : '')));
            const text = (random(3) ? '# T\n' : '') + lines.join('\n') + '\n';
            const doc = parseProjectMap(text);
            const saved = serializeProjectMap(doc);
            if (characters(saved) !== characters(text) || !projectMapReadsBackTheSame(asProjectMapFileSays(doc))) wrong.push(text);
            const moved = inOrder(saved.replace(/<!-- c -->/g, '')) !== inOrder(text.replace(/<!-- c -->/g, ''));
            if (projectMapCanBeEdited(text, doc) && (moved || serializeProjectMap(parseProjectMap(saved)) !== saved)) wrong.push(text);
        }
        expect(wrong).toEqual([]);
    });

    it('lets nothing typed on one branch swallow the next one', () => {
        const random = randomFrom(7);
        const words = ['甲', 'src/a.ts', '`p/q`', '：', ': ', '- ', '[ ] ', '# ', '```', '~~~', '````', '|', '<b>', ' — ', '1. ', '<!-- c -->', '\n', '\n\n', '   '];
        const some = (n: number) => Array.from({ length: random(n) }, () => words[random(words.length)]).join('');
        const characters = (text: string) => [...text.replace(/[\s:：—–\-*+#`~]/g, '')].sort().join('');
        const wrong: string[] = [];
        for (let i = 0; i < 5000; i += 1) {
            const doc = parseProjectMap('# T\n\n- 头\n- 尾\n');
            const typed = { name: `名${some(4).replace(/\n/g, ' ')}`, desc: some(4).replace(/\n/g, ' ').trim(), note: some(9).trim() };
            const edited: ProjectMapDoc = { ...doc, root: { ...doc.root, children: [{ ...doc.root.children[0]!, ...typed }, doc.root.children[1]!] } };
            const again = asProjectMapFileSays(edited);
            const last = again.root.children[again.root.children.length - 1]!;
            if (last.name !== '尾'
                || characters(serializeProjectMap(again)) !== characters(`T尾${typed.name}${typed.desc}${typed.note}`)
                || !projectMapReadsBackTheSame(again)) wrong.push(JSON.stringify(typed));
        }
        expect(wrong).toEqual([]);
    });
});

describe('where the map is kept', () => {
    it('is a folder of its own inside the project', () => {
        expect(projectMapFilePath('/w/app')).toBe('/w/app/.piggercode/project-map.md');
        expect(projectMapFilePath('/w/app/')).toBe('/w/app/.piggercode/project-map.md');
        expect(projectMapIgnoreFilePath('/')).toBe('/.piggercode/.gitignore');
    });

    it('is kept out of Git by adding only the lines that are missing', () => {
        const own = 'project-map.md\n.gitignore\n';
        expect(planProjectMapIgnoreLines(null)).toEqual({ add: own, ownRules: false });
        expect(planProjectMapIgnoreLines('')).toEqual({ add: own, ownRules: false });
        expect(planProjectMapIgnoreLines('*.log')).toEqual({ add: `\n${own}`, ownRules: true });
        expect(planProjectMapIgnoreLines('project-map.md\r\n*.log\r\n')).toEqual({ add: '.gitignore\n', ownRules: true });
        expect(planProjectMapIgnoreLines('.gitignore\nproject-map.md')).toEqual({ add: '', ownRules: false });
        expect(planProjectMapIgnoreLines('old-project-map.md\n')).toEqual({ add: own, ownRules: true });
    });
});

describe('keepProjectMapIds', () => {
    const read = (text: string) => parseProjectMap(text).root;

    it('keeps the ids of items that are still there, also when others came, went or were renamed', () => {
        const before = read('# A\n\n- 甲\n  - 一\n- 乙\n- 丙\n');
        const after = keepProjectMapIds(before, read('# A\n\n- 新\n- 甲\n  - 一\n  - 二\n- 丙：有了说明\n'));
        const [fresh, first, third] = after.children;
        expect(after.id).toBe(before.id);
        expect(first!.id).toBe(before.children[0]!.id);
        expect(first!.children[0]!.id).toBe(before.children[0]!.children[0]!.id);
        expect(third!.id).toBe(before.children[2]!.id);
        const ids = [after, ...after.children, ...first!.children].map((node) => node.id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(before.children.map((node) => node.id)).not.toContain(fresh!.id);

        const renamed = keepProjectMapIds(before, read('# A\n\n- 甲甲\n  - 一\n- 乙\n- 丙\n'));
        expect(renamed.children[0]!.id).toBe(before.children[0]!.id);
    });

    it('gives back the very same items where nothing changed, so their cards need not draw again', () => {
        const before = read('# A\n\n- 甲\n  - 一\n- 乙\n');
        expect(keepProjectMapIds(before, read('# A\n\n- 甲\n  - 一\n- 乙\n'))).toBe(before);
        const after = keepProjectMapIds(before, read('# A\n\n- 甲\n  - 一\n- 乙：变了\n'));
        expect(after.children[0]).toBe(before.children[0]);
        expect(after.children[1]).not.toBe(before.children[1]);
    });
});

describe('projectMapStillSays', () => {
    const WAS = [
        '# A', '', '一句话。', '', '<!-- 骨架生成于 2026-12-24，对应提交 abc1234 -->', '<!-- 备份留 30 天 -->', '',
        '- 甲：管甲', '  - [ ] 甲一 `src/guess`：做成这样', '', '    备注。',
        '- 乙', '', '图上放不下的一段。', '',
    ].join('\n');
    const stillSays = (now: string) => projectMapStillSays(parseProjectMap(now), parseProjectMap(WAS));

    it('is so after an agent ticked a to-do, corrected its path and added to the map', () => {
        expect(stillSays(WAS)).toBe(true);
        expect(stillSays([
            '# A', '', '一句话。', '', '<!-- 骨架生成于 2026-12-25，对应提交 0f9e8d7 -->', '<!-- 备份留 30 天 -->', '',
            '- 新的一块', '  - 里面一条',
            '- 乙 `src/b`：有了说明', '', '图上放不下的一段。', '',
            '- 甲：管甲，也管丙', '  - 甲二', '  - [x] 甲一 `src/one.ts`：做成这样', '', '    备注。', '    还差一点。', '',
        ].join('\n'))).toBe(true);
    });

    it.each([
        ['the name of the project', '# A', '# B'],
        ['its description', '一句话。', '另一句。'],
        ['an item', '- 乙\n', ''],
        ['the name of an item', '- 乙\n', '- 乙乙\n'],
        ['a description', '：管甲', '：管别的'],
        ['a note', '    备注。\n', ''],
        ['the place of an item', '- 甲：管甲\n', '- 甲：管甲\n- 丙\n'],
        ['text the map cannot show', '图上放不下的一段。', ''],
        ['a comment', '30 天', '3 天'],
    ])('is not so without %s', (_what, there, instead) => {
        expect(WAS).toContain(there);
        expect(stillSays(WAS.replace(there, instead))).toBe(false);
    });

    it('needs one for each, also among items with the same name and among comments', () => {
        const two = '# A\n\n<!-- 先备份 -->\n<!-- 先备份 -->\n\n- 登录：密码\n- 登录：密码和验证码\n';
        const stillSaysBoth = (now: string) => projectMapStillSays(parseProjectMap(now), parseProjectMap(two));
        expect(stillSaysBoth(two.replace('- 登录：密码\n', '- 新的\n'))).toBe(false);
        expect(stillSaysBoth(two.replace('<!-- 先备份 -->\n', ''))).toBe(false);
        expect(stillSaysBoth(`${two.replace('- 登录：密码\n', '')}- 登录：密码\n`)).toBe(true); // the other way round
    });
});
