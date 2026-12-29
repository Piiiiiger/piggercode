import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import test from 'node:test';

import {
  collectInternalDependencyNames,
  collectWorkspacePackageJsonPaths,
  findMonorepoRoot,
} from './monorepoPackages.mjs';

async function createTree(t, files) {
  const root = await mkdtemp(join(tmpdir(), 'happier-monorepo-packages-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [path, value] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), JSON.stringify(value), 'utf8');
  }
  return root;
}

const listPackages = async (root) => (await collectWorkspacePackageJsonPaths(root)).map((path) => relative(root, path)).sort();

test('findMonorepoRoot walks up to the checkout and answers null outside one', async (t) => {
  const root = await createTree(t, {
    'apps/ui/package.json': {},
    'apps/cli/package.json': {},
    'apps/server/package.json': {},
    'packages/protocol/src/index.json': {},
  });
  assert.equal(findMonorepoRoot(join(root, 'packages', 'protocol', 'src')), root);
  assert.equal(findMonorepoRoot(root), root);

  const elsewhere = await createTree(t, { 'apps/cli/package.json': {} });
  assert.equal(findMonorepoRoot(join(elsewhere, 'apps', 'cli')), null);
  assert.equal(findMonorepoRoot(''), null);
});

test('collectWorkspacePackageJsonPaths follows the workspace list, wildcards included', async (t) => {
  const root = await createTree(t, {
    'package.json': { workspaces: { packages: ['apps/cli', 'packages/*', 'plugins/plugin-*/core', '!packages/old'] } },
    'apps/cli/package.json': {},
    'apps/unlisted/package.json': {},
    'packages/agents/package.json': {},
    'packages/protocol/package.json': {},
    'packages/no-manifest/readme.json': {},
    'plugins/plugin-a/core/package.json': {},
    'plugins/other/core/package.json': {},
  });
  assert.deepEqual(await listPackages(root), [
    'apps/cli/package.json',
    'packages/agents/package.json',
    'packages/protocol/package.json',
    'plugins/plugin-a/core/package.json',
  ]);
});

test('collectWorkspacePackageJsonPaths takes apps/ and packages/ when no list exists', async (t) => {
  const root = await createTree(t, {
    'apps/cli/package.json': {},
    'packages/protocol/package.json': {},
    'plugins/a/package.json': {},
  });
  assert.deepEqual(await listPackages(root), ['apps/cli/package.json', 'packages/protocol/package.json']);
});

test('collectInternalDependencyNames keeps this repository\'s packages, unscoped ones too when it knows them', () => {
  const pkgJson = {
    name: '@piggercode/cli',
    dependencies: { '@piggercode/protocol': '0.0.0', 'privacy-kit': '0.0.0', zod: '4' },
    optionalDependencies: { '@piggercode/agents': '0.0.0' },
    devDependencies: { '@piggercode/protocol': '0.0.0', '@piggercode/cli': '0.0.0' },
  };
  assert.deepEqual(collectInternalDependencyNames(pkgJson, '@piggercode/cli'), ['@piggercode/protocol', '@piggercode/agents']);
  assert.deepEqual(
    collectInternalDependencyNames(pkgJson, '@piggercode/cli', {
      workspacePackageNames: ['@piggercode/protocol', 'privacy-kit'],
    }),
    ['@piggercode/protocol', 'privacy-kit'],
  );
});
