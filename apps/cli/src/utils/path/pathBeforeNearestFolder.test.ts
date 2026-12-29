import { describe, expect, it } from 'vitest';

import { pathBeforeNearestFolder } from './pathBeforeNearestFolder';

describe('pathBeforeNearestFolder', () => {
  it.each([
    ['/home/alice/src/piggercode/apps/cli/dist/index.mjs', '/home/alice/src/piggercode/apps/cli'],
    ['/home/alice/dist/piggercode/package-dist/index.mjs', '/home/alice/dist/piggercode'],
    ['C:\\Users\\alice\\src\\piggercode\\src\\index.ts', 'C:/Users/alice/src/piggercode'],
    ['/home/alice/piggercode/index.mjs', null],
  ])('cuts %s at the nearest folder', (path, root) => {
    expect(pathBeforeNearestFolder(path, ['src', 'dist', 'package-dist'])).toBe(root);
  });
});
