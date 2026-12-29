import { readFile } from 'node:fs/promises';
import { join, resolve as resolvePath } from 'node:path';

import { repoRootDir } from '../paths';
import { resolveCliTestLaunchSpec } from './cliLaunchSpec';
import { sanitizeCliTestEnv } from './cliTestEnv';
import { runLoggedCommand } from './spawnProcess';

/** Runs one command of the program with the given home and relay, and returns what it printed. Fails when it does. */
export async function runCliCommand(params: Readonly<{
  testDir: string;
  cliHomeDir: string;
  serverUrl: string;
  webappUrl: string;
  env: NodeJS.ProcessEnv;
  label: string;
  args: string[];
  timeoutMs?: number;
  launchOptions?: Readonly<{
    snapshotDir?: string;
    preferSourceEntrypoint?: boolean;
    skipSourceFreshnessCheck?: boolean;
    skipSharedDepsBuild?: boolean;
  }>;
}>): Promise<string> {
  const sanitizedEnv = sanitizeCliTestEnv(params.env);
  const cliLaunchSpec = await resolveCliTestLaunchSpec(
    { testDir: params.testDir, env: sanitizedEnv },
    {
      snapshotDir: params.launchOptions?.snapshotDir ?? resolvePath(join(params.testDir, 'cli-dist')),
      preferSourceEntrypoint: params.launchOptions?.preferSourceEntrypoint,
      skipSourceFreshnessCheck: params.launchOptions?.skipSourceFreshnessCheck,
    },
  );
  const stdoutPath = resolvePath(join(params.testDir, `cli.${params.label}.stdout.log`));
  const stderrPath = resolvePath(join(params.testDir, `cli.${params.label}.stderr.log`));

  await runLoggedCommand({
    command: cliLaunchSpec.command,
    args: [...cliLaunchSpec.args, ...params.args],
    cwd: repoRootDir(),
    env: {
      ...sanitizedEnv,
      ...(params.launchOptions?.skipSharedDepsBuild ? { PIGGERCODE_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1' } : {}),
      ...(cliLaunchSpec.env ?? {}),
      CI: '1',
      PIGGERCODE_SESSION_AUTOSTART_DAEMON: '0',
      PIGGERCODE_HOME_DIR: params.cliHomeDir,
      PIGGERCODE_SERVER_URL: params.serverUrl,
      PIGGERCODE_WEBAPP_URL: params.webappUrl,
      PIGGERCODE_DISABLE_CAFFEINATE: '1',
      PIGGERCODE_VARIANT: 'dev',
    },
    stdoutPath,
    stderrPath,
    timeoutMs: params.timeoutMs,
  });

  return await readFile(stdoutPath, 'utf8');
}
