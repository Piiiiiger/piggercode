import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleText, captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';

const envKeys = [
  'PIGGERCODE_HOME_DIR',
  'PIGGERCODE_BUILTIN_RELAY_URL',
  'PIGGERCODE_SERVER_URL',
  'PIGGERCODE_LOCAL_SERVER_URL',
  'PIGGERCODE_PUBLIC_SERVER_URL',
  'PIGGERCODE_WEBAPP_URL',
  'PIGGERCODE_ACTIVE_SERVER_ID',
] as const;

/** Nobody has set up or chosen a relay on this computer, and it names no built-in one. */
describe('commands on a computer without a relay', () => {
  let home = '';
  let envScope = createEnvKeyScope(envKeys);
  let previousExitCode: typeof process.exitCode;

  beforeEach(async () => {
    home = await createTempDir('piggercode-no-relay-');
    envScope = createEnvKeyScope(envKeys);
    envScope.patch({
      PIGGERCODE_HOME_DIR: home,
      PIGGERCODE_BUILTIN_RELAY_URL: '',
      PIGGERCODE_SERVER_URL: undefined,
      PIGGERCODE_LOCAL_SERVER_URL: undefined,
      PIGGERCODE_PUBLIC_SERVER_URL: undefined,
      PIGGERCODE_WEBAPP_URL: undefined,
      PIGGERCODE_ACTIVE_SERVER_ID: undefined,
    });
    vi.resetModules();
    previousExitCode = process.exitCode;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    envScope.restore();
    vi.resetModules();
    process.exitCode = previousExitCode;
    await removeTempDir(home);
  });

  async function printed(run: () => Promise<unknown>): Promise<string> {
    const output = captureConsoleText();
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit:${code ?? 0}`);
    }) as never);
    try {
      await run().catch((error: unknown) => {
        if (!(error instanceof Error && error.message.startsWith('exit:'))) throw error;
      });
      return output.text();
    } finally {
      output.restore();
    }
  }

  it.each([
    ['server list', async () => await (await import('./server')).handleServerCommand(['list'])],
    ['server current', async () => await (await import('./server')).handleServerCommand(['current'])],
    ['server test', async () => await (await import('./server')).handleServerCommand(['test'])],
    ['auth status', async () => await (await import('./auth')).handleAuthCommand(['status'])],
    ['auth login', async () => await (await import('./auth')).handleAuthCommand(['login'])],
    ['daemon status --all', async () => await (await import('./daemon')).handleDaemonCliCommand({
      args: ['daemon', 'status', '--all'], rawArgv: [], terminalRuntime: null,
    })],
  ])('%s says that there is no relay yet and how to get one', async (_command, run) => {
    const text = await printed(run);

    expect(text).toContain('piggercode setup');
    expect(text).not.toContain('relay.invalid');
  });

  it('lists no relay in the JSON of `server list`', async () => {
    const output = captureStdoutJsonOutput<{ data: { profiles: unknown[] } }>();
    try {
      await (await import('./server')).handleServerCommand(['list', '--json']);

      expect(output.json().data.profiles).toEqual([]);
    } finally {
      output.restore();
    }
  });

  it('leaves the stand-in out of the status report, which names the setup', async () => {
    const { resolveDoctorRepairAuthContext } = await import('@/diagnostics/doctorRepair/resolveDoctorRepairAuthContext');
    const { renderAuthentication } = await import('./serviceRepair/sections/renderAuthentication');

    const context = await resolveDoctorRepairAuthContext();

    expect(context).toMatchObject({ activeServerUrl: null, authSignals: [], hasAnyServerProfile: false });
    expect(renderAuthentication([], context.hasAnyServerProfile).join('\n')).toContain('piggercode setup');
  });

  it('still lists the relays someone added', async () => {
    const { addServerProfile, listServerProfiles } = await import('@/server/serverProfiles');
    await addServerProfile({ name: 'home', serverUrl: 'https://home.example.test', webappUrl: 'https://home.example.test', use: false });

    expect((await listServerProfiles()).map((profile) => profile.id)).toEqual(['home']);
  });

  it('uses the built-in relay this computer names later, although settings were saved before', async () => {
    const { updateSettings } = await import('@/persistence');
    await updateSettings((current) => ({ ...current, onboardingCompleted: true }));

    envScope.patch({ PIGGERCODE_BUILTIN_RELAY_URL: 'https://named-later.example.test' });
    vi.resetModules();
    const { configuration } = await import('@/configuration');
    const { getActiveServerProfile, listServerProfiles } = await import('@/server/serverProfiles');

    expect(configuration.serverUrl).toBe('https://named-later.example.test');
    expect(configuration.webappUrl).toBe('https://named-later.example.test');
    expect((await getActiveServerProfile()).serverUrl).toBe('https://named-later.example.test');
    expect(await listServerProfiles()).toHaveLength(1);
  });
});
