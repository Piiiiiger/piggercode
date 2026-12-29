import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import cliDistBuildManifest from '../cliDistBuildManifest.cjs';

export function writeNodePackageFixture({ repoRoot, packageName, packageJson = {}, files = { 'index.js': 'module.exports = {};\n' } }) {
  const packageDir = join(repoRoot, 'node_modules', ...packageName.split('/'));
  mkdirSync(packageDir, { recursive: true });
  writeFileSync(
    join(packageDir, 'package.json'),
    JSON.stringify(
      {
        name: packageName,
        version: '1.0.0',
        ...packageJson,
      },
      null,
      2,
    ),
    'utf8',
  );
  for (const [relativePath, content] of Object.entries(files)) {
    const filePath = join(packageDir, ...relativePath.split('/'));
    mkdirSync(join(filePath, '..'), { recursive: true });
    writeFileSync(filePath, content, 'utf8');
  }
}

/** `sharp` with its native parts for Linux on x64, which a built payload must carry. */
export function writeLinuxX64SharpFixtures(repoRoot) {
  const optionalDependencies = Object.fromEntries(['linux', 'linuxmusl'].flatMap((platform) => [
    [`@img/sharp-${platform}-x64`, '0.35.5'],
    [`@img/sharp-libvips-${platform}-x64`, '1.3.4'],
  ]));
  writeNodePackageFixture({ repoRoot, packageName: 'sharp', packageJson: { version: '0.35.5', optionalDependencies } });
  for (const [packageName, version] of Object.entries(optionalDependencies)) {
    writeNodePackageFixture({ repoRoot, packageName, packageJson: { version, os: ['linux'], cpu: ['x64'] } });
  }
}

/** A finished CLI build: its files and the manifest the build writes about them. */
export function writeCliDistFixture(cliDistDir, files = { 'index.mjs': 'console.log("cli");\n' }) {
  mkdirSync(cliDistDir, { recursive: true });
  for (const [relativePath, content] of Object.entries(files)) {
    const path = join(cliDistDir, relativePath);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, content, 'utf8');
  }
  cliDistBuildManifest.writeCliDistBuildManifest(join(cliDistDir, 'index.mjs'));
}
