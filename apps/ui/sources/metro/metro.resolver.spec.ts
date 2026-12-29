import { describe, expect, it } from 'vitest';
import { resolve } from 'node:path';

describe('metro.config.js (resolver)', () => {
  it('normalizes the monorepo web entry request back to the UI workspace entry file', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const config = require('../../metro.config.js');

    const res = config.resolver.resolveRequest(
      {
        originModulePath: resolve(process.cwd(), '..'),
        resolveRequest: () => ({ type: 'empty' }),
      },
      './apps/ui/index.ts',
      'web',
    );

    expect(res?.type).toBe('sourceFile');
    expect(String(res?.filePath)).toBe(resolve(process.cwd(), 'index.ts'));
  });

  it('does not inject the monorepo root into watchFolders when the workspace entry file already lives under projectRoot', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const config = require('../../metro.config.js');
    const repoRoot = resolve(process.cwd(), '../..');

    expect(config.projectRoot).toBe(resolve(process.cwd()));
    expect(config.watchFolders).not.toContain(repoRoot);
  });
});
