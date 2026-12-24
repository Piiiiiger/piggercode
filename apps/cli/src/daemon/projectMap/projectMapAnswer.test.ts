import { serializeProjectMap } from '@piggercode/protocol';
import { describe, expect, it } from 'vitest';

import { findProjectMap, isLimitNotice, keepRealPaths } from './projectMapAnswer';

const MAP = '# Paper Shop\n\nSells notebooks.\n\n- Shop `src/shop.ts`: shows the goods\n  - Cart `src/cart`: holds what was chosen\n- Orders: lists them';

describe('finding the map in an answer', () => {
  it('takes the block the AI was asked for, and nothing it said around it', () => {
    const map = findProjectMap(`I looked at everything.\r\n\r\n\`\`\`markdown\r\n${MAP.replace(/\n/g, '\r\n')}\r\n\`\`\`\r\n\r\nShall I go on?`);
    expect(serializeProjectMap(map!)).toBe(serializeProjectMap(findProjectMap(MAP)!));
    expect(map).toMatchObject({ root: { name: 'Paper Shop', desc: 'Sells notebooks.' } });
    expect(map!.root.children.map((item) => item.name)).toEqual(['Shop', 'Orders']);
  });

  it('takes the last one when the AI wrote it twice, and passes over blocks that are something else', () => {
    const first = MAP.replace('Paper Shop', 'First try');
    const map = findProjectMap(`\`\`\`md\n${first}\n\`\`\`\nBetter:\n~~~~\n${MAP}\n~~~~\nIt starts with:\n\`\`\`sh\n# start it\nnpm start\n\`\`\``);
    expect(map!.root.name).toBe('Paper Shop');
  });

  it('takes a map written without a block, without what was said after it', () => {
    const map = findProjectMap(`Here it is:\n\n${MAP}\n\nTell me what to change.`);
    expect(map!.root.children).toHaveLength(2);
    expect(JSON.stringify(map)).not.toContain('Tell me');
  });

  it('finds none in anything else', () => {
    expect(findProjectMap('')).toBeNull();
    expect(findProjectMap('I cannot open this folder.')).toBeNull();
    expect(findProjectMap('# Problem\n\n- The folder is empty')).toBeNull();
    expect(findProjectMap('I would need:\n- the README\n- the source')).toBeNull();
  });
});

describe('an answer that is only the notice of a used-up quota', () => {
  it('is known by being that one line', () => {
    expect(isLimitNotice("You've hit your limit · resets 3am (Asia/Tokyo)\n")).toBe(true);
    expect(isLimitNotice('The billing page shows the invoices.\nThe cart shows the goods.')).toBe(false);
    expect(isLimitNotice('This is not a code project.')).toBe(false);
  });
});

describe('keeping only real paths', () => {
  const real = new Set(['src/shop.ts', 'src/cart']);
  const has = async (path: string) => real.has(path);
  const pathsOf = async (paths: string) => {
    const map = findProjectMap(`# Shop\n${paths}`)!;
    return (await keepRealPaths(map.root, has)).children.map((item) => [item.name, item.path]);
  };

  it('writes them one way and drops what the project does not have, but never the item', async () => {
    expect(await pathsOf('- Shop `./src//shop.ts`: a\n- Cart `src/cart/`: b\n- Old `src/old.ts`: c')).toEqual([
      ['Shop', 'src/shop.ts'], ['Cart', 'src/cart'], ['Old', ''],
    ]);
  });

  it('asks for nothing outside the project', async () => {
    const asked: string[] = [];
    const map = findProjectMap('# Shop\n- A `../other/secret`: a\n- B `/etc/passwd`: b\n- C `.`: c\n- D `src/../..`: d')!;
    const kept = await keepRealPaths(map.root, async (path) => { asked.push(path); return true; });
    expect(asked).toEqual([]);
    expect(kept.children.map((item) => [item.name, item.path])).toEqual([['A', ''], ['B', ''], ['C', ''], ['D', '']]);
  });

  it('keeps the words of an item that was only a path', async () => {
    expect(await pathsOf('- `src/cart`: b\n- `src/old.ts`: c')).toEqual([['', 'src/cart'], ['src/old.ts', '']]);
  });
});
