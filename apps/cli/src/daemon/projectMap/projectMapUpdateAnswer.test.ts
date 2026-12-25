import { parseProjectMap, serializeProjectMap } from '@piggercode/protocol';
import { describe, expect, it } from 'vitest';

import type { ProjectChanges } from './projectChanges';
import { applyUpdateAnswer } from './projectMapUpdateAnswer';

//          0 Shop, 1 App, 2 Cart, 3 Prices, 4 Pay, 5 Reports, 6 Extras, 7 Gifts, 8 Refunds, 9 Login
const MAP = `# Shop

Sells things.

- App \`app\`：what the customer sees
  - Cart \`app/cart\`：holds what was chosen
    - Prices \`app/cart/prices.ts\`：adds it up
- Pay \`pay\`：takes the money

  Ask Ann before changing this.
- Reports \`reports\`：a page for each month
- Extras：small things
  - Gifts \`gifts.ts\`：wraps a present
- [ ] Refunds \`refunds\`：give money back
- [x] Login \`login\`：lets customers in
`;

const same = 'the same map';

async function update(answer: string, changes: Partial<ProjectChanges>, there: readonly string[] = [], text = MAP): Promise<string | null> {
  const map = parseProjectMap(text);
  const next = await applyUpdateAnswer({
    map,
    answer,
    changes: { added: [], deleted: [], modified: [], commits: [], ...changes },
    isThere: async (path) => there.some((one) => one === path || one.startsWith(`${path}/`)),
  });
  return next && (next === map ? same : serializeProjectMap(next));
}

/** The map with one line put after another, or in its place. */
const withLine = (after: string, line: string): string => MAP.replace(`${after}\n`, `${after}\n${line}\n`);

describe('what an AI says has to change on a map', () => {
  it('is nothing most of the time, and no answer when it says something else', async () => {
    const changes = { modified: ['app/cart/total.ts'] };
    expect(await update('NOTHING', changes)).toBe(same);
    expect(await update('**NOTHING** - only a fix.', changes)).toBe(same);
    expect(await update('I cannot help with that.', changes)).toBeNull();
    expect(await update('', changes)).toBeNull();
  });

  it('adds a new part where it belongs', async () => {
    const changes = { added: ['app/search/index.ts'] };
    const there = ['app/search/index.ts'];
    const inApp = MAP.replace('- Pay ', '  - Search `app/search`：finds things\n- Pay ');
    expect(await update('ADD 1 | Search | app/search | finds things', changes, there)).toBe(inApp);
    // Left at the top, though its folder belongs to a part of the map; and with marks of its own.
    expect(await update('- ADD 0 | `Search` | `app/search/` | finds things', changes, there)).toBe(inApp);
    expect(await update('ADD 0 | Search | search.ts | finds things', { added: ['search.ts'] }, ['search.ts'])).toBe(`${MAP}- Search \`search.ts\`：finds things\n`);
    // In a to-do and below the last level there is no place for it.
    expect(await update('ADD 8 | Search | app/search | finds things', changes, there)).toBe(inApp);
    expect(await update('ADD 3 | Search | app/search | finds things', changes, there))
      .toBe(withLine('    - Prices `app/cart/prices.ts`：adds it up', '    - Search `app/search`：finds things'));
  });

  it('adds nothing the changes did not bring, or the map has already', async () => {
    const added = ['app/search/index.ts', 'refunds/index.ts', '.piggercode/other.md'];
    for (const line of [
      'ADD 1 | Search | app/find | not there',
      'ADD 1 | Old | app/old | there for long',
      'ADD 0 | Refunds | refunds | gives money back',
      'ADD 0 | Up | ../elsewhere | outside',
      'ADD 0 | Root | . | everything',
      'ADD 0 | Map | .piggercode/other.md | the map itself',
      'ADD 1 | | app/search | without a name',
      'ADD 1 | Search',
      'ADD 77 | Search | app/search | in nothing',
    ]) expect(await update(line, { added }, [...added, 'app/old/index.ts', 'app/find-more']), line).toBe(same);
    expect(await update('ADD 1 | Search | app/search | gone again', { added }, [])).toBe(same);
    expect(await update('ADD 1 | Search | app/search | finds\nADD 1 | Find | app/search | again', { added }, added))
      .toBe(MAP.replace('- Pay ', '  - Search `app/search`：finds\n- Pay '));
  });

  it('moves a part that is somewhere else now, with what is inside', async () => {
    const changes = { deleted: ['app/cart/index.ts', 'app/cart/prices.ts'], added: ['shared/cart/index.ts', 'shared/cart/prices.ts'] };
    const there = ['app/main.ts', 'shared/cart/index.ts', 'shared/cart/prices.ts'];
    expect(await update('MOVE 2 | shared/cart', changes, there)).toBe(
      MAP.replace('`app/cart`', '`shared/cart`').replace('`app/cart/prices.ts`', '`shared/cart/prices.ts`'),
    );
    for (const line of ['MOVE 2 | shared/basket', 'MOVE 2 | pay', 'MOVE 1 | shared/cart', 'MOVE 8 | shared/cart', 'MOVE 6 | shared/cart', 'MOVE 2 |']) {
      expect(await update(line, changes, [...there, 'pay/index.ts']), line).toBe(same);
    }
    // Another item has that place.
    expect(await update('MOVE 2 | pay', { ...changes, added: ['pay/cart.ts'] }, ['pay/cart.ts'])).toBe(same);
    // Still in its old place as well.
    expect(await update('MOVE 2 | shared/cart', changes, [...there, 'app/cart/index.ts'])).toBe(same);
  });

  it('says anew what a part is for only where something changed', async () => {
    const changes = { modified: ['reports/month.ts'], added: ['gifts.ts'] };
    expect(await update('TEXT 5 | a page for each week', changes)).toBe(MAP.replace('a page for each month', 'a page for each week'));
    expect(await update('TEXT 7 | wraps | ties', changes)).toBe(MAP.replace('wraps a present', 'wraps | ties'));
    for (const line of ['TEXT 4 | gives money away', 'TEXT 6 | large things', 'TEXT 0 | Buys things.', 'TEXT 9 | keeps customers out', 'TEXT 5 |']) {
      expect(await update(line, { ...changes, modified: [...changes.modified, 'login/index.ts'] }), line).toBe(same);
    }
  });

  it('takes off a part only when all of it is gone and the user has written nothing in it', async () => {
    const deleted = ['app/cart/index.ts', 'app/cart/prices.ts', 'pay/index.ts', 'reports/month.ts', 'refunds/index.ts', 'login/index.ts'];
    expect(await update('DELETE 5', { deleted })).toBe(MAP.replace('- Reports `reports`：a page for each month\n', ''));
    expect(await update('DELETE 2\nDELETE 3', { deleted })).toBe(
      MAP.replace('  - Cart `app/cart`：holds what was chosen\n    - Prices `app/cart/prices.ts`：adds it up\n', ''),
    );
    for (const line of ['DELETE 4', 'DELETE 8', 'DELETE 9', 'DELETE 6', 'DELETE 7', 'DELETE 0']) expect(await update(line, { deleted }), line).toBe(same);
    // A part of it is still there, or is gone for longer than the changes say.
    expect(await update('DELETE 2', { deleted }, ['app/cart/prices.ts'])).toBe(same);
    expect(await update('DELETE 2', { deleted: ['app/cart/index.ts'] })).toBe(same);
    expect(await update('DELETE 5', { deleted: [] })).toBe(same);
  });

  it('writes nothing the file would say differently', async () => {
    const added = ['new.ts'];
    expect(await update('ADD 0 | [x] New: `one` | new.ts | [ ] a: b `c`', { added }, added)).toBe(`${MAP}- New one \`new.ts\`：[ ] a: b \`c\`\n`);
  });

  it('is not used when it cannot be told what is there', async () => {
    const map = parseProjectMap(MAP);
    await expect(applyUpdateAnswer({
      map,
      answer: 'DELETE 5',
      changes: { added: [], deleted: ['reports/month.ts'], modified: [], commits: [] },
      isThere: async () => { throw new Error('asleep'); },
    })).rejects.toThrow('asleep');
  });
});
