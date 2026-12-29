import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const policyCommand = fileURLToPath(new URL('./validateTestPolicy.ts', import.meta.url));

function checkRepositoryWith(testFile: string): ReturnType<typeof spawnSync> {
  const root = mkdtempSync(join(tmpdir(), 'piggercode-test-policy-'));
  try {
    mkdirSync(join(root, 'apps', 'cli', 'src'), { recursive: true });
    writeFileSync(join(root, 'apps', 'cli', 'src', 'example.test.ts'), testFile);
    return spawnSync(process.execPath, ['--experimental-strip-types', policyCommand], { cwd: root, encoding: 'utf8' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('the policy command fails and names the file with a finding', () => {
  const result = checkRepositoryWith("it.only('focus', () => {});");
  assert.equal(result.status, 1, String(result.stderr));
  assert.match(String(result.stderr), /apps\/cli\/src\/example\.test\.ts/);
});

test('the policy command passes a repository without findings', () => {
  const result = checkRepositoryWith("it('ordinary', () => { console.log('allowed'); });");
  assert.equal(result.status, 0, String(result.stderr));
});
