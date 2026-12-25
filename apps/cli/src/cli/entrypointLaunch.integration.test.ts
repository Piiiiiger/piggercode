import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import packageJson from '../../package.json';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createSpawnHappyCliEnvScope } from '@/testkit/process/spawnHappyCliHarness';
import { buildHappyCliSubprocessInvocation } from '@/utils/spawnHappyCLI';

const TELL_AT_EXIT = 'data:text/javascript,process.on("exit",()=>console.log(`deprecations silenced: ${process.noDeprecation}`))';

describe('starting the program', () => {
  const envScope = createSpawnHappyCliEnvScope();
  afterEach(() => envScope.restore());

  it.each([
    ['through node, as the service starts a session', (argv: readonly string[]) => argv],
    // The compiled program: nothing silences what the libraries it carries warn of.
    ['without flags for node', (argv: readonly string[]) => argv.filter((arg) => arg !== '--no-warnings' && arg !== '--no-deprecation')],
  ] as const)('runs and keeps deprecation warnings out of the terminal: %s', async (_name, launch) => {
    envScope.patch({
      PIGGERCODE_CLI_SUBPROCESS_RUNTIME: 'node',
      PIGGERCODE_CLI_SUBPROCESS_PREFER_TSX: '1',
      PIGGERCODE_CLI_SUBPROCESS_RUNTIME_BACKED: undefined,
      PIGGERCODE_VARIANT: 'dev',
    });
    const { argv, env } = buildHappyCliSubprocessInvocation(['--version']);
    await withTempDir('piggercode-entrypoint-', (dir) => {
      const result = spawnSync(process.execPath, ['--import', TELL_AT_EXIT, ...launch(argv)], {
        cwd: dir,
        env: { ...process.env, ...env, NODE_OPTIONS: '', PIGGERCODE_HOME_DIR: join(dir, 'home'), PIGGERCODE_CLI_UPDATE_CHECK: '0' },
        encoding: 'utf8',
        timeout: 60_000,
      });

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain(packageJson.version);
      expect(result.stdout).toContain('deprecations silenced: true');
    });
  }, 90_000);
});
