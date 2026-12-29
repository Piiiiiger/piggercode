import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';

import { projectPathFromModuleUrl } from './projectPath';

describe('projectPathFromModuleUrl', () => {
  it('finds the CLI package root of a checkout that itself lies in a folder named src or dist', () => {
    const root = join(process.cwd(), 'src', 'dist', 'piggercode', 'apps', 'cli');

    expect(projectPathFromModuleUrl(pathToFileURL(join(root, 'dist', 'api-test.mjs')).href)).toBe(root);
    expect(projectPathFromModuleUrl(pathToFileURL(join(root, 'src', 'projectPath.ts')).href)).toBe(root);
  });

  it('keeps source and normal dist modules anchored at the CLI package root', () => {
    expect(projectPathFromModuleUrl(pathToFileURL(join(process.cwd(), 'src', 'projectPath.ts')).href)).toBe(
      process.cwd(),
    );
    expect(projectPathFromModuleUrl(pathToFileURL(join(process.cwd(), 'dist', 'api-test.mjs')).href)).toBe(
      process.cwd(),
    );
  });
});
