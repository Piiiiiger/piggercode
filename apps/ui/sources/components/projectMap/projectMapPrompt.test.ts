import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { parseProjectMap } from '@piggercode/protocol';
import { setPreferredLanguageFromSettings } from '@/text';

import { buildProjectMapPrompt, countProjectMapPromptItemsInside } from './projectMapPrompt';

const MAP = `# 小店

- 前台 \`apps/web\`：客人看到的页面
  - [ ] 夜间模式：跟着系统走
    现在只有白天的颜色
    - [ ] 开关：放在右上角
    - [x] 配色
    - 图标 \`apps/web/icons\`
  - 购物车
    - [ ] 优惠券
- [ ] 后台
`;

describe('buildProjectMapPrompt', () => {
    const { root } = parseProjectMap(MAP);
    const [front] = root.children;
    const build = (scopeId: string | null, leftOut: string[] = [], from = root) => buildProjectMapPrompt({
        root: from, scopeId, leftOut: new Set(leftOut), folderName: 'shop', file: '/w/shop/.piggercode/project-map.md',
    });

    beforeEach(() => { setPreferredLanguageFromSettings('zh-Hans'); });
    afterEach(() => { setPreferredLanguageFromSettings(null); });

    it('says what is to do in the chosen part, where it belongs and where to look, and leaves finished things out', () => {
        const prompt = build(front!.id);
        expect(prompt).toContain(`请在“小店”中完成以下 2 项任务。
任务来自项目骨架 /w/shop/.piggercode/project-map.md。`);
        expect(prompt).toContain(`
1. 前台 › 夜间模式
   要求：跟着系统走
   现在只有白天的颜色
   相关路径：apps/web
   包括：
   - 开关：放在右上角
   - 图标 \`apps/web/icons\`

2. 前台 › 购物车 › 优惠券
   相关路径：apps/web

只完成以上内容。`);
        expect(prompt).not.toContain('配色');
        expect(prompt).not.toContain('后台');
    });

    it('takes the whole map only when asked to, and leaves out what was unticked', () => {
        expect(build(null)).toBe('');
        const [dark] = front!.children;
        const prompt = build(root.id, [dark!.id]);
        expect(prompt).toContain('完成以下 2 项任务');
        expect(prompt).toContain('2. 后台\n');
        expect(prompt).not.toContain('夜间模式');
        expect(build(dark!.id, [dark!.id])).toBe('');
    });

    it('leaves out what was unticked also when it comes along inside another to-do', () => {
        const [dark] = front!.children;
        const [toggle] = dark!.children;
        const prompt = build(root.id, [toggle!.id]);
        expect(prompt).toContain('1. 前台 › 夜间模式');
        expect(prompt).toContain('图标 `apps/web/icons`');
        expect(prompt).not.toContain('开关');
        // What is finished already does not come along either.
        expect(countProjectMapPromptItemsInside(dark!, new Set())).toBe(2);
        expect(countProjectMapPromptItemsInside(dark!, new Set([toggle!.id]))).toBe(1);
    });

    it('does not speak of parts that say nothing yet', () => {
        const typing = parseProjectMap('# A\n\n- [ ] 甲\n  - [ ] \n').root;
        expect(build(typing.id, [], typing)).toContain('\n1. 甲\n\n只完成以上内容。');
    });

    it('calls a project without a title by its folder', () => {
        const untitled = parseProjectMap('- [ ] 甲\n').root;
        expect(build(untitled.id, [], untitled)).toContain('请在“shop”中完成以下 1 项任务。\n任务来自');
    });
});
