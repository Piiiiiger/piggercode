import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { packagePreparedTargetBinary } from './binary-release.mjs';

test('a release archive carries the licence beside the program', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-archive-'));
  try {
    const name = 'program-v1.2.3-linux-x64';
    const stageDir = join(root, 'stage', name);
    const outDir = join(root, 'out');
    mkdirSync(stageDir, { recursive: true });
    mkdirSync(outDir);
    writeFileSync(join(stageDir, 'program'), '');

    const archive = await packagePreparedTargetBinary({
      product: 'program',
      version: '1.2.3',
      target: { os: 'linux', arch: 'x64', exeExt: '' },
      stageDir,
      outDir,
    });

    assert.equal(
      execFileSync('tar', ['-xzOf', archive.path, `${name}/LICENCE`], { encoding: 'utf8' }),
      readFileSync(new URL('../../../../LICENCE', import.meta.url), 'utf8'),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
