import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { applyServicePlan, buildServiceDefinition, planServiceAction, type ServiceBackend } from './manager.js';

const SECRET = 'a "b" \\n $HOME `id` 100%';

describe('a service with a private environment', () => {
  let homeDir = '';

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'private-env-service-'));
  });

  afterEach(async () => {
    await rm(homeDir, { recursive: true, force: true });
  });

  async function install(backend: ServiceBackend) {
    const definition = buildServiceDefinition({
      backend,
      homeDir,
      spec: {
        label: 'relay',
        programArgs: ['/opt/relay/bin/relay'],
        env: { PORT: '3005', GITHUB_CLIENT_SECRET: SECRET },
        privateEnv: true,
      },
    });
    await applyServicePlan(planServiceAction({
      backend,
      action: 'install',
      label: 'relay',
      definitionPath: definition.path,
      definitionContents: definition.contents,
      definitionMode: definition.mode,
      envFile: definition.envFile,
    }), { runCommands: false });
    return definition;
  }

  const modeOf = async (path: string) => (await stat(path)).mode & 0o777;

  // `systemctl show` tells every user a system unit's `Environment=`, whatever the unit file's mode is.
  it('names a file only its owner can read in a systemd unit instead of the settings', async () => {
    const definition = await install('systemd-user');

    expect(definition.contents).not.toContain('Environment=');
    expect(definition.contents).toContain(`EnvironmentFile=${definition.envFile!.path}\n`);
    expect(await modeOf(definition.path)).toBe(0o644);
    expect(await modeOf(definition.envFile!.path)).toBe(0o600);

    // systemd reads double-quoted values the way a shell does.
    const readBack = execFileSync('/bin/sh', [
      '-c', 'set -a; . "$1"; printf "%s|%s" "$PORT" "$GITHUB_CLIENT_SECRET"', 'sh', definition.envFile!.path,
    ], { encoding: 'utf8' });
    expect(readBack).toBe(`3005|${SECRET}`);
  });

  it('leaves the settings in a launchd definition only its owner can read', async () => {
    const definition = await install('launchd-user');

    expect(definition.contents).toContain('GITHUB_CLIENT_SECRET');
    expect(definition.envFile).toBeUndefined();
    expect(await modeOf(definition.path)).toBe(0o600);
  });
});
