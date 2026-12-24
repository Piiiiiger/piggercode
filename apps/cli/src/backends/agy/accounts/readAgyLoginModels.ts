import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { listAgyModels, type AgyListedModel } from '@/backends/agy/models/listAgyModels';
import { agyLaunchEnv } from '@/backends/agy/nativeTerminal/agyNativeTerminal';
import { requireProviderCliLaunchSpec } from '@/runtime/managedTools/requireProviderCliLaunchSpec';
import { logger } from '@/ui/logger';

import { agyCommandOnLogin, prepareAgyLoginMountPoints } from './agyAccountNamespace';
import type { AgyModelsLogin } from './agyLoginModels';

/**
 * Asks agy which models a login has (`agy models`; it sends no prompt), run as a session on that login runs: with that
 * login's sign-in and the settings of agy's own home, so what it lists is what a session there can use. It runs in an
 * empty folder and always ends. Null when agy listed nothing.
 */
export async function readAgyLoginModels(params: Readonly<{
  login: AgyModelsLogin;
  /** agy's own home. */
  realHomeDir: string;
  accountsDir: string;
  timeoutMs: number;
  agy?: Readonly<{ command: string; args: readonly string[] }>;
}>): Promise<readonly AgyListedModel[] | null> {
  const { login } = params;
  let dir: string | null = null;
  try {
    const agy = params.agy ?? requireProviderCliLaunchSpec('agy', { processEnv: process.env });
    dir = await mkdtemp(join(tmpdir(), 'pc-agy-models-'));
    if (login.homeDir) await prepareAgyLoginMountPoints(params.realHomeDir);
    const { cli, env } = agyCommandOnLogin({
      accountHomeDir: login.homeDir,
      linkPath: join(params.accountsDir, login.accountId),
      entry: login.entry,
      cli: { command: agy.command, args: [...agy.args, 'models'] },
      env: { ...agyLaunchEnv(join(dir, 'state.json')), HOME: params.realHomeDir },
    });
    const models = await listAgyModels({ ...cli, cwd: dir, env, timeoutMs: params.timeoutMs });
    if (models) return models;
    logger.infoFile('[agy-accounts] agy listed no models on a login', { accountId: login.accountId });
    return null;
  } catch (error) {
    logger.infoFile('[agy-accounts] Could not ask agy for a login\'s models', {
      accountId: login.accountId,
      message: error instanceof Error ? error.message : String(error),
    });
    return null;
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
