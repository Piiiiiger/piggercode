import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

const { spawnSyncSpy } = vi.hoisted(() => ({
  spawnSyncSpy: vi.fn(),
}));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawnSync: spawnSyncSpy,
  };
});

import { runBackendSessionCliCommand } from './runBackendSessionCliCommand';
import * as authModule from '@/ui/auth';
import * as persistenceModule from '@/persistence';
import * as accountSettingsModule from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import * as providerSettingsModule from '@/settings/providerSettings';
import { logger } from '@/ui/logger';
import * as nativeTerminalModule from '@/terminal/nativeTerminal/runNativeTerminal';
import { AIBackendProfileSchema } from '@piggercode/protocol';
import type { Credentials } from '@/persistence';
import { PIGGERCODE_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY } from '@/agent/runtime/sessionConnectedServicesBindingsEnv';

afterEach(() => {
  vi.restoreAllMocks();
  spawnSyncSpy.mockReset();
  delete process.env.PIGGERCODE_CODEX_PATH;
  delete process.env.PIGGERCODE_CODEX_BACKEND_MODE;
  delete process.env.PIGGERCODE_EXPERIMENTAL_CODEX_ACP;
  delete process.env.CONNECTED_SERVICE_TEST_TOKEN;
  delete process.env[PIGGERCODE_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY];
});

/**
 * The terminal already runs on a Codex account its PiggerCode parent chose (the bindings are in its environment), so
 * a direct launch does not choose one. Tests about other parts of a direct launch start this way: with no account, a
 * direct Codex or Claude launch does not start (it never runs on the machine's own CLI login).
 */
function runsOnInheritedCodexAccount(): void {
  process.env[PIGGERCODE_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY] = JSON.stringify({
    v: 1,
    bindingsByServiceId: { 'openai-codex': { source: 'connected', selection: 'profile', profileId: 'work' } },
  });
}

describe('runBackendSessionCliCommand', () => {
  function makeJwtWithSub(sub: string): string {
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ sub })).toString('base64url');
    return `${header}.${payload}.signature`;
  }

  it('reports a daemon-started backend rejection after session creation and before its webhook', async () => {
    const credentials = { token: 'x' } as any;
    vi.spyOn(persistenceModule, 'readCredentials').mockResolvedValue(credentials);
    vi.spyOn(authModule, 'ensureMachineIdForCredentials').mockResolvedValue({ machineId: 'machine-1' } as any);
    vi.spyOn(accountSettingsModule, 'bootstrapAccountSettingsContext').mockResolvedValue({
      source: 'none',
      settings: {} as any,
      settingsVersion: 0,
      loadedAtMs: Date.now(),
      whenRefreshed: null,
    } as any);

    const startupError = Object.assign(new Error('post-session startup failure'), {
      argv: ['--token', 'argv-secret-value'],
      env: { OPENAI_API_KEY: 'env-secret-value' },
    });
    let sessionCreated = false;
    let webhookSent = false;
    const run = vi.fn(async () => {
      sessionCreated = true;
      throw startupError;
    });
    const fatalSpy = vi.spyOn(logger, 'fatal').mockImplementation(() => {});
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: string | number | null) => {
      throw new Error(`process.exit(${code ?? ''})`);
    }) as typeof process.exit);

    await expect(runBackendSessionCliCommand({
      context: { args: ['codex', '--started-by', 'daemon'], terminalRuntime: null } as any,
      loadRun: async () => run,
      agentIdForAccountSettings: 'codex' as any,
    })).rejects.toThrow('process.exit(1)');

    expect(sessionCreated).toBe(true);
    expect(webhookSent).toBe(false);
    expect(fatalSpy).toHaveBeenCalledWith(startupError);
    expect(consoleErrorSpy).toHaveBeenCalledWith(expect.stringContaining('post-session startup failure'));
    exitSpy.mockRestore();
  });

  it('fast-paths terminal starts by avoiding auth/setup and using fast account settings bootstrap', async () => {
    runsOnInheritedCodexAccount();
    const credentials = { token: 'x' } as any;

    const authSpy = vi.spyOn(authModule, 'authAndSetupMachineIfNeeded').mockResolvedValue({ credentials } as any);
    const readCredentialsSpy = vi.spyOn(persistenceModule, 'readCredentials').mockResolvedValue(credentials);
    vi.spyOn(persistenceModule, 'readSettings').mockResolvedValue({ machineId: 'machine-1' } as any);
    const bootstrapSpy = vi.spyOn(accountSettingsModule, 'bootstrapAccountSettingsContext').mockResolvedValue({
      source: 'none',
      settings: {} as any,
      settingsVersion: 0,
      loadedAtMs: Date.now(),
      whenRefreshed: null,
    } as any);

    const run = vi.fn().mockResolvedValue(undefined);
    const loadRun = vi.fn().mockResolvedValue(run);

    await runBackendSessionCliCommand({
      context: { args: ['codex'], terminalRuntime: null } as any,
      loadRun,
      agentIdForAccountSettings: 'codex' as any,
    });

    expect(readCredentialsSpy).toHaveBeenCalled();
    expect(authSpy).not.toHaveBeenCalled();
    expect(bootstrapSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'codex',
        credentials,
        mode: 'fast',
        refresh: 'auto',
      }),
    );
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ credentials }));
  });

  it('materializes the configured Connected Services default for a direct backend launch', async () => {
    const credentials = { token: 'x' } as any;
    vi.spyOn(persistenceModule, 'readCredentials').mockResolvedValue(credentials);
    vi.spyOn(persistenceModule, 'readSettings').mockResolvedValue({ machineId: 'machine-1' } as any);
    vi.spyOn(accountSettingsModule, 'bootstrapAccountSettingsContext').mockResolvedValue({
      source: 'cache',
      settings: {
        connectedServicesDefaultAuthByAgentIdV1: {
          v: 1,
          bindingsByAgentId: {
            codex: {
              v: 1,
              bindingsByServiceId: {
                'openai-codex': {
                  source: 'connected',
                  selection: 'group',
                  groupId: 'team',
                },
              },
            },
          },
        },
      },
      settingsVersion: 1,
      loadedAtMs: Date.now(),
      whenRefreshed: null,
    } as any);
    const cleanup = vi.fn();
    const materialize = vi.fn(async ({ connectedServices }: any) => ({
      env: { CONNECTED_SERVICE_TEST_TOKEN: 'selected' },
      cleanupOnFailure: cleanup,
      cleanupOnExit: cleanup,
      connectedServices,
    }));
    const run = vi.fn(async () => {
      expect(process.env.CONNECTED_SERVICE_TEST_TOKEN).toBe('selected');
    });

    await runBackendSessionCliCommand({
      context: { args: ['codex'], terminalRuntime: null } as any,
      loadRun: async () => run,
      agentIdForAccountSettings: 'codex' as any,
      resolveDirectConnectedServiceEnvironmentFn: materialize,
    });

    expect(materialize).toHaveBeenCalledWith(expect.objectContaining({
      agentId: 'codex',
      connectedServices: {
        v: 1,
        bindingsByServiceId: {
          openai: { source: 'native' },
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'team',
          },
        },
      },
    }));
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(process.env.CONNECTED_SERVICE_TEST_TOKEN).toBeUndefined();
  });

  it('uses the cached fast account settings snapshot without waiting for refresh', async () => {
    runsOnInheritedCodexAccount();
    const credentials = { token: 'x' } as any;

	    vi.spyOn(persistenceModule, 'readCredentials').mockResolvedValue(credentials);
	    vi.spyOn(persistenceModule, 'readSettings').mockResolvedValue({ machineId: 'machine-1' } as any);

	    const cachedSettings = { schemaVersion: 6, marker: 'cached' } as any;
	    let refreshed = false;
	    const whenRefreshed = new Promise<any>(() => {});

    vi.spyOn(accountSettingsModule, 'bootstrapAccountSettingsContext').mockResolvedValue({
      source: 'cache',
	      settings: cachedSettings,
      settingsVersion: 0,
      loadedAtMs: Date.now(),
      whenRefreshed,
    } as any);

	    const run = vi.fn(async (params: any) => {
	      expect(refreshed).toBe(false);
        expect(params.accountSettingsContext?.settings).toBe(cachedSettings);
	    });
	    const loadRun = vi.fn().mockResolvedValue(run);

	    const commandPromise = runBackendSessionCliCommand({
	      context: { args: ['codex'], terminalRuntime: null } as any,
	      loadRun,
	      agentIdForAccountSettings: 'codex' as any,
	    });

	    await commandPromise;
	    expect(run).toHaveBeenCalled();
	  });

  it('forces a fresh blocking account settings bootstrap for daemon-started sessions', async () => {
    const credentials = { token: 'x' } as any;

    const authSpy = vi.spyOn(authModule, 'authAndSetupMachineIfNeeded').mockResolvedValue({ credentials } as any);
    vi.spyOn(persistenceModule, 'readCredentials').mockResolvedValue(credentials);
    vi.spyOn(persistenceModule, 'readSettings').mockResolvedValue({ machineId: 'machine-1' } as any);
    const bootstrapSpy = vi.spyOn(accountSettingsModule, 'bootstrapAccountSettingsContext').mockResolvedValue({
      source: 'none',
      settings: {} as any,
      settingsVersion: 0,
      loadedAtMs: Date.now(),
      whenRefreshed: null,
    } as any);

    const run = vi.fn().mockResolvedValue(undefined);
    const loadRun = vi.fn().mockResolvedValue(run);

    await runBackendSessionCliCommand({
      context: { args: ['codex', '--started-by', 'daemon'], terminalRuntime: null } as any,
      loadRun,
      agentIdForAccountSettings: 'codex' as any,
    });

    expect(authSpy).not.toHaveBeenCalled();
    expect(bootstrapSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'blocking',
        refresh: 'force',
      }),
    );
  });

  it('ignores obsolete child account settings version hints for daemon-started sessions', async () => {
    const credentials = { token: 'x' } as Credentials;

    vi.spyOn(authModule, 'authAndSetupMachineIfNeeded').mockResolvedValue({ credentials } as any);
    vi.spyOn(persistenceModule, 'readCredentials').mockResolvedValue(credentials);
    vi.spyOn(persistenceModule, 'readSettings').mockResolvedValue({ machineId: 'machine-1' } as any);
    const bootstrapSpy = vi.spyOn(accountSettingsModule, 'bootstrapAccountSettingsContext').mockResolvedValue({
      source: 'cache',
      settings: {} as any,
      settingsVersion: 9,
      loadedAtMs: Date.now(),
      whenRefreshed: null,
    } as any);

    const run = vi.fn().mockResolvedValue(undefined);
    const loadRun = vi.fn().mockResolvedValue(run);

    await runBackendSessionCliCommand({
      context: { args: ['codex', '--started-by', 'daemon', '--account-settings-version-hint', '9'], terminalRuntime: null } as any,
      loadRun,
      agentIdForAccountSettings: 'codex' as any,
    });

    expect(bootstrapSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'blocking',
        refresh: 'force',
      }),
    );
    expect(bootstrapSpy).toHaveBeenCalledWith(
      expect.not.objectContaining({
        minSettingsVersion: expect.any(Number),
      }),
    );
    expect(run).toHaveBeenCalled();
  });

  it('forces refresh without blocking Codex terminal starts on fast account settings', async () => {
    runsOnInheritedCodexAccount();
    const credentials = { token: 'x' } as any;

    vi.spyOn(persistenceModule, 'readCredentials').mockResolvedValue(credentials);
    vi.spyOn(persistenceModule, 'readSettings').mockResolvedValue({ machineId: 'machine-1' } as any);
    const cachedSettings = { schemaVersion: 6, marker: 'cached' } as any;
    let refreshed = false;
    const whenRefreshed = new Promise<any>(() => {});
    const bootstrapSpy = vi.spyOn(accountSettingsModule, 'bootstrapAccountSettingsContext').mockResolvedValue({
      source: 'cache',
      settings: cachedSettings,
      settingsVersion: 0,
      loadedAtMs: Date.now(),
      whenRefreshed,
    } as any);

    const run = vi.fn(async (params: any) => {
      expect(refreshed).toBe(false);
      expect(params.accountSettingsContext?.settings).toBe(cachedSettings);
    });
    const loadRun = vi.fn().mockResolvedValue(run);

    await runBackendSessionCliCommand({
      context: { args: ['codex', '--refresh-settings'], terminalRuntime: null } as any,
      loadRun,
      agentIdForAccountSettings: 'codex' as any,
    });

    expect(bootstrapSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'fast',
        refresh: 'force',
      }),
    );
    expect(run).toHaveBeenCalled();
  });

  it('binds machine id selection to decoded token sub when credentials already exist', async () => {
    runsOnInheritedCodexAccount();
    const credentials = { token: makeJwtWithSub('acct-b') } as any;

    const authSpy = vi.spyOn(authModule, 'authAndSetupMachineIfNeeded').mockResolvedValue({ credentials } as any);
    vi.spyOn(persistenceModule, 'readCredentials').mockResolvedValue(credentials);
    const ensureMachineSpy = vi.spyOn(authModule, 'ensureMachineIdForCredentials').mockResolvedValue({ machineId: 'machine-acct-b' } as any);
    vi.spyOn(accountSettingsModule, 'bootstrapAccountSettingsContext').mockResolvedValue({
      source: 'none',
      settings: {} as any,
      settingsVersion: 0,
      loadedAtMs: Date.now(),
      whenRefreshed: null,
    } as any);

    const run = vi.fn().mockResolvedValue(undefined);
    const loadRun = vi.fn().mockResolvedValue(run);

    await runBackendSessionCliCommand({
      context: { args: ['codex'], terminalRuntime: null } as any,
      loadRun,
      agentIdForAccountSettings: 'codex' as any,
    });

    expect(authSpy).not.toHaveBeenCalled();
    expect(ensureMachineSpy).toHaveBeenCalledWith(credentials);
  });

  it('passes provider spawn extras from account settings into the backend run', async () => {
    runsOnInheritedCodexAccount();
    const credentials = { token: 'x' } as any;

    delete process.env.PIGGERCODE_CODEX_BACKEND_MODE;
    delete process.env.PIGGERCODE_EXPERIMENTAL_CODEX_ACP;
    vi.spyOn(persistenceModule, 'readCredentials').mockResolvedValue(credentials);
    vi.spyOn(authModule, 'ensureMachineIdForCredentials').mockResolvedValue({ machineId: 'machine-1' } as any);
    vi.spyOn(accountSettingsModule, 'bootstrapAccountSettingsContext').mockResolvedValue({
      source: 'network',
      settings: { codexBackendMode: 'acp' } as any,
      settingsVersion: 1,
      loadedAtMs: Date.now(),
      whenRefreshed: null,
    } as any);

    const run = vi.fn().mockResolvedValue(undefined);
    const loadRun = vi.fn().mockResolvedValue(run);

    await runBackendSessionCliCommand({
      context: { args: ['codex'], terminalRuntime: null } as any,
      loadRun,
      agentIdForAccountSettings: 'codex' as any,
    });

    expect(run).toHaveBeenCalledWith(expect.objectContaining({
      codexBackendMode: 'acp',
    }));
    expect(run).toHaveBeenCalledWith(expect.not.objectContaining({
      experimentalCodexAcp: true,
    }));
  });

  it('falls back to the legacy Codex ACP flag only when no canonical backend mode is present', async () => {
    runsOnInheritedCodexAccount();
    const credentials = { token: 'x' } as any;

    vi.spyOn(persistenceModule, 'readCredentials').mockResolvedValue(credentials);
    vi.spyOn(authModule, 'ensureMachineIdForCredentials').mockResolvedValue({ machineId: 'machine-1' } as any);
    vi.spyOn(accountSettingsModule, 'bootstrapAccountSettingsContext').mockResolvedValue({
      source: 'network',
      settings: {} as any,
      settingsVersion: 1,
      loadedAtMs: Date.now(),
      whenRefreshed: null,
    } as any);
    vi.spyOn(providerSettingsModule, 'resolveProviderSpawnExtrasForRuntime').mockReturnValue({
      experimentalCodexAcp: true,
    });

    const run = vi.fn().mockResolvedValue(undefined);
    const loadRun = vi.fn().mockResolvedValue(run);

    await runBackendSessionCliCommand({
      context: { args: ['codex'], terminalRuntime: null } as any,
      loadRun,
      agentIdForAccountSettings: 'codex' as any,
    });

    expect(run).toHaveBeenCalledWith(expect.objectContaining({
      experimentalCodexAcp: true,
    }));
    expect(run).toHaveBeenCalledWith(expect.not.objectContaining({
      codexBackendMode: expect.anything(),
    }));
  });

  it('can force account settings loading without a built-in agent id', async () => {
    const credentials = { token: 'x' } as any;

    vi.spyOn(persistenceModule, 'readCredentials').mockResolvedValue(credentials);
    vi.spyOn(authModule, 'ensureMachineIdForCredentials').mockResolvedValue({ machineId: 'machine-1' } as any);
    const bootstrapSpy = vi.spyOn(accountSettingsModule, 'bootstrapAccountSettingsContext').mockResolvedValue({
      source: 'network',
      settings: { schemaVersion: 6, marker: 'no-agent-settings' } as any,
      settingsVersion: 1,
      loadedAtMs: Date.now(),
      whenRefreshed: null,
    } as any);

    const run = vi.fn().mockResolvedValue(undefined);
    const loadRun = vi.fn().mockResolvedValue(run);

    await runBackendSessionCliCommand({
      context: { args: ['some-command'], terminalRuntime: null } as any,
      loadRun,
      loadAccountSettings: true,
    });

    expect(bootstrapSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        credentials,
        mode: 'fast',
        refresh: 'auto',
      }),
    );
    expect(bootstrapSpy.mock.calls[0]?.[0]).not.toHaveProperty('agentId');
    expect(run).toHaveBeenCalledWith(expect.objectContaining({
      accountSettingsContext: expect.objectContaining({
        settings: expect.objectContaining({
          marker: 'no-agent-settings',
        }),
      }),
    }));
  });

  it('lets an explicit Codex ACP env override win over account settings for direct CLI runs', async () => {
    runsOnInheritedCodexAccount();
    const previous = process.env.PIGGERCODE_EXPERIMENTAL_CODEX_ACP;
    process.env.PIGGERCODE_EXPERIMENTAL_CODEX_ACP = '0';

    try {
      const credentials = { token: 'x' } as any;

      vi.spyOn(persistenceModule, 'readCredentials').mockResolvedValue(credentials);
      vi.spyOn(authModule, 'ensureMachineIdForCredentials').mockResolvedValue({ machineId: 'machine-1' } as any);
      vi.spyOn(accountSettingsModule, 'bootstrapAccountSettingsContext').mockResolvedValue({
        source: 'network',
        settings: { codexBackendMode: 'acp' } as any,
        settingsVersion: 1,
        loadedAtMs: Date.now(),
        whenRefreshed: null,
      } as any);

      const run = vi.fn().mockResolvedValue(undefined);
      const loadRun = vi.fn().mockResolvedValue(run);

      await runBackendSessionCliCommand({
        context: { args: ['codex'], terminalRuntime: null } as any,
        loadRun,
        agentIdForAccountSettings: 'codex' as any,
      });

      expect(run).toHaveBeenCalledWith(expect.not.objectContaining({ experimentalCodexAcp: true }));
    } finally {
      if (previous === undefined) {
        delete process.env.PIGGERCODE_EXPERIMENTAL_CODEX_ACP;
      } else {
        process.env.PIGGERCODE_EXPERIMENTAL_CODEX_ACP = previous;
      }
    }
  });

  it('does not let provider spawn extras override core session start fields', async () => {
    runsOnInheritedCodexAccount();
    const credentials = { token: 'x' } as any;

    vi.spyOn(persistenceModule, 'readCredentials').mockResolvedValue(credentials);
    vi.spyOn(authModule, 'ensureMachineIdForCredentials').mockResolvedValue({ machineId: 'machine-1' } as any);
    vi.spyOn(accountSettingsModule, 'bootstrapAccountSettingsContext').mockResolvedValue({
      source: 'network',
      settings: { codexBackendMode: 'acp' } as any,
      settingsVersion: 1,
      loadedAtMs: Date.now(),
      whenRefreshed: null,
    } as any);
    vi.spyOn(providerSettingsModule, 'resolveProviderSpawnExtrasForRuntime').mockReturnValue({
      codexBackendMode: 'acp',
      experimentalCodexAcp: true,
      startedBy: 'daemon',
      resume: 'provider-resume',
      existingSessionId: 'provider-session',
    });

    const run = vi.fn().mockResolvedValue(undefined);
    const loadRun = vi.fn().mockResolvedValue(run);

    await runBackendSessionCliCommand({
      context: { args: ['codex', '--resume', 'cli-resume'], terminalRuntime: null } as any,
      loadRun,
      agentIdForAccountSettings: 'codex' as any,
    });

    expect(run).toHaveBeenCalledWith(expect.objectContaining({
      startedBy: 'terminal',
      resume: 'cli-resume',
      existingSessionId: undefined,
      codexBackendMode: 'acp',
    }));
    expect(run).toHaveBeenCalledWith(expect.not.objectContaining({
      experimentalCodexAcp: true,
    }));
  });

  it('applies --profile env overlay and exposes profile id via PIGGERCODE_SESSION_PROFILE_ID', async () => {
    runsOnInheritedCodexAccount();
    const priorProfileId = process.env.PIGGERCODE_SESSION_PROFILE_ID;
    const priorFoo = process.env.FOO;

    const credentials: Credentials = {
      token: 'x',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
    };

    vi.spyOn(persistenceModule, 'readCredentials').mockResolvedValue(credentials);
    vi.spyOn(persistenceModule, 'readSettings').mockResolvedValue({ machineId: 'machine-1' } as any);
    vi.spyOn(authModule, 'ensureMachineIdForCredentials').mockResolvedValue({ machineId: 'machine-1' } as any);

    const profile = AIBackendProfileSchema.parse({
      id: 'work',
      name: 'Work',
      environmentVariables: [{ name: 'FOO', value: 'bar' }],
      envVarRequirements: [],
      compatibility: {},
      isBuiltIn: false,
      createdAt: 0,
      updatedAt: 0,
      version: '1.0.0',
    });

    vi.spyOn(accountSettingsModule, 'bootstrapAccountSettingsContext').mockResolvedValue({
      source: 'none',
      settings: { profiles: [profile] } as any,
      settingsVersion: 0,
      loadedAtMs: Date.now(),
      whenRefreshed: null,
    } as any);

    const run = vi.fn(async () => {
      expect(process.env.PIGGERCODE_SESSION_PROFILE_ID).toBe('work');
      expect(process.env.FOO).toBe('bar');
    });
    const loadRun = vi.fn().mockResolvedValue(run);

    try {
      await runBackendSessionCliCommand({
        context: { args: ['codex', '--profile', 'work'], terminalRuntime: null } as any,
        loadRun,
        agentIdForAccountSettings: 'codex' as any,
      });
    } finally {
      if (typeof priorProfileId === 'string') {
        process.env.PIGGERCODE_SESSION_PROFILE_ID = priorProfileId;
      } else {
        delete process.env.PIGGERCODE_SESSION_PROFILE_ID;
      }
      if (typeof priorFoo === 'string') {
        process.env.FOO = priorFoo;
      } else {
        delete process.env.FOO;
      }
    }
  });

  it('shows combined PiggerCode and provider help without auth or session startup', async () => {
    const root = join(tmpdir(), `happier-codex-help-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const codexPath = join(root, process.platform === 'win32' ? 'codex.cmd' : 'codex');
    mkdirSync(root, { recursive: true });
    writeFileSync(codexPath, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n', 'utf8');
    if (process.platform !== 'win32') chmodSync(codexPath, 0o755);
    process.env.PIGGERCODE_CODEX_PATH = codexPath;
    spawnSyncSpy.mockReturnValue({ status: 0, signal: null, error: undefined } as any);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const readCredentialsSpy = vi.spyOn(persistenceModule, 'readCredentials').mockResolvedValue({ token: 'x' } as any);
    const authSpy = vi.spyOn(authModule, 'authAndSetupMachineIfNeeded').mockResolvedValue({ credentials: { token: 'x' } } as any);
    const loadRun = vi.fn();

    try {
      await runBackendSessionCliCommand({
        context: { args: ['codex', '--help'], terminalRuntime: null } as any,
        loadRun,
        agentIdForAccountSettings: 'codex' as any,
      });

      expect(spawnSyncSpy).toHaveBeenCalledWith(
        codexPath,
        ['--help'],
        expect.objectContaining({
          stdio: 'inherit',
          windowsHide: true,
        }),
      );
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('piggercode'));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('codex CLI Options'));
      expect(loadRun).not.toHaveBeenCalled();
      expect(readCredentialsSpy).not.toHaveBeenCalled();
      expect(authSpy).not.toHaveBeenCalled();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('forwards provider subcommand context when showing combined help', async () => {
    const root = join(tmpdir(), `happier-codex-subcommand-help-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const codexPath = join(root, process.platform === 'win32' ? 'codex.cmd' : 'codex');
    mkdirSync(root, { recursive: true });
    writeFileSync(codexPath, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n', 'utf8');
    if (process.platform !== 'win32') chmodSync(codexPath, 0o755);
    process.env.PIGGERCODE_CODEX_PATH = codexPath;
    spawnSyncSpy.mockReturnValue({ status: 0, signal: null, error: undefined } as any);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const loadRun = vi.fn();

    try {
      await runBackendSessionCliCommand({
        context: { args: ['codex', 'exec', '--help'], terminalRuntime: null } as any,
        loadRun,
        agentIdForAccountSettings: 'codex' as any,
      });

      expect(spawnSyncSpy).toHaveBeenCalledWith(
        codexPath,
        ['exec', '--help'],
        expect.objectContaining({
          stdio: 'inherit',
          windowsHide: true,
        }),
      );
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('codex exec --help'));
      expect(loadRun).not.toHaveBeenCalled();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('short-circuits --version to the resolved provider CLI without auth or session startup', async () => {
    const root = join(tmpdir(), `happier-codex-version-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const codexPath = join(root, process.platform === 'win32' ? 'codex.cmd' : 'codex');
    mkdirSync(root, { recursive: true });
    writeFileSync(codexPath, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n', 'utf8');
    if (process.platform !== 'win32') chmodSync(codexPath, 0o755);
    process.env.PIGGERCODE_CODEX_PATH = codexPath;
    spawnSyncSpy.mockReturnValue({ status: 0, signal: null, error: undefined } as any);

    const readCredentialsSpy = vi.spyOn(persistenceModule, 'readCredentials').mockResolvedValue({ token: 'x' } as any);
    const authSpy = vi.spyOn(authModule, 'authAndSetupMachineIfNeeded').mockResolvedValue({ credentials: { token: 'x' } } as any);
    const loadRun = vi.fn();

    try {
      await runBackendSessionCliCommand({
        context: { args: ['codex', '--version'], terminalRuntime: null } as any,
        loadRun,
        agentIdForAccountSettings: 'codex' as any,
      });

      expect(spawnSyncSpy).toHaveBeenCalledWith(
        codexPath,
        ['--version'],
        expect.objectContaining({
          stdio: 'inherit',
          windowsHide: true,
        }),
      );
      expect(loadRun).not.toHaveBeenCalled();
      expect(readCredentialsSpy).not.toHaveBeenCalled();
      expect(authSpy).not.toHaveBeenCalled();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('short-circuits Codex -V to the resolved provider CLI without auth or session startup', async () => {
    const root = join(tmpdir(), `happier-codex-version-uppercase-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const codexPath = join(root, process.platform === 'win32' ? 'codex.cmd' : 'codex');
    mkdirSync(root, { recursive: true });
    writeFileSync(codexPath, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n', 'utf8');
    if (process.platform !== 'win32') chmodSync(codexPath, 0o755);
    process.env.PIGGERCODE_CODEX_PATH = codexPath;
    spawnSyncSpy.mockReturnValue({ status: 0, signal: null, error: undefined } as any);

    const readCredentialsSpy = vi.spyOn(persistenceModule, 'readCredentials').mockResolvedValue({ token: 'x' } as any);
    const authSpy = vi.spyOn(authModule, 'authAndSetupMachineIfNeeded').mockResolvedValue({ credentials: { token: 'x' } } as any);
    const loadRun = vi.fn();

    try {
      await runBackendSessionCliCommand({
        context: { args: ['codex', '-V'], terminalRuntime: null } as any,
        loadRun,
        agentIdForAccountSettings: 'codex' as any,
        versionFlags: ['-v', '-V', '--version'],
      });

      expect(spawnSyncSpy).toHaveBeenCalledWith(
        codexPath,
        ['-V'],
        expect.objectContaining({
          stdio: 'inherit',
          windowsHide: true,
        }),
      );
      expect(loadRun).not.toHaveBeenCalled();
      expect(readCredentialsSpy).not.toHaveBeenCalled();
      expect(authSpy).not.toHaveBeenCalled();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('refuses a direct Codex launch that names no PiggerCode account instead of running on the machine login', async () => {
    vi.spyOn(persistenceModule, 'readCredentials').mockResolvedValue({ token: 'x' } as any);
    vi.spyOn(persistenceModule, 'readSettings').mockResolvedValue({ machineId: 'machine-1' } as any);
    vi.spyOn(accountSettingsModule, 'bootstrapAccountSettingsContext').mockResolvedValue({
      source: 'none',
      settings: {} as any,
      settingsVersion: 0,
      loadedAtMs: Date.now(),
      whenRefreshed: null,
    } as any);
    vi.spyOn(logger, 'fatal').mockImplementation(() => {});
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation(((code?: string | number | null) => {
      throw new Error(`process.exit(${code ?? ''})`);
    }) as typeof process.exit);
    const run = vi.fn(async () => {});
    const runNativeTerminal = vi.spyOn(nativeTerminalModule, 'runNativeTerminal').mockResolvedValue(undefined);
    // A Claude account inherited from a surrounding Claude session is not one Codex can use.
    process.env[PIGGERCODE_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY] = JSON.stringify({
      v: 1,
      bindingsByServiceId: { 'claude-subscription': { source: 'connected', selection: 'profile', profileId: 'a' } },
    });

    for (const launch of [
      { args: ['codex'], loadRun: async () => run },
      { args: ['codex', '--native-terminal'], loadRun: async () => run, loadNativeTerminal: async () => ({ flavor: 'codex', name: 'Codex', logPrefix: '[codex-terminal]', planLaunch: vi.fn() }) },
    ]) {
      consoleErrorSpy.mockClear();
      await expect(runBackendSessionCliCommand({
        context: { args: launch.args, terminalRuntime: null } as any,
        loadRun: launch.loadRun,
        ...(launch.loadNativeTerminal ? { loadNativeTerminal: launch.loadNativeTerminal } : {}),
        agentIdForAccountSettings: 'codex' as any,
      } as any)).rejects.toThrow('process.exit(1)');
      expect(consoleErrorSpy).toHaveBeenCalledWith(expect.stringContaining('run only on PiggerCode accounts'));
    }
    expect(run).not.toHaveBeenCalled();
    expect(runNativeTerminal).not.toHaveBeenCalled();
  });

  it('runs every session of a provider without chat sessions as a terminal, without --native-terminal', async () => {
    const credentials = { token: 'x' } as any;
    vi.spyOn(persistenceModule, 'readCredentials').mockResolvedValue(credentials);
    vi.spyOn(persistenceModule, 'readSettings').mockResolvedValue({ machineId: 'machine-1' } as any);
    const runNativeTerminal = vi.spyOn(nativeTerminalModule, 'runNativeTerminal').mockResolvedValue(undefined);
    const provider = { flavor: 'agy', name: 'Antigravity', logPrefix: '[agy-terminal]', planLaunch: vi.fn() } as const;

    await runBackendSessionCliCommand({
      context: { args: ['agy', '--resume', 'conversation-1'], terminalRuntime: null } as any,
      loadNativeTerminal: async () => provider,
      agentIdForAccountSettings: 'agy',
    });

    expect(runNativeTerminal).toHaveBeenCalledWith(expect.objectContaining({
      provider,
      credentials,
      startedBy: 'terminal',
      resumeId: 'conversation-1',
    }));
  });
  it('refuses options an Antigravity session cannot take instead of dropping them, before any session starts', async () => {
    vi.spyOn(persistenceModule, 'readCredentials').mockResolvedValue({ token: 'x' } as any);
    vi.spyOn(persistenceModule, 'readSettings').mockResolvedValue({ machineId: 'machine-1' } as any);
    const runNativeTerminal = vi.spyOn(nativeTerminalModule, 'runNativeTerminal').mockResolvedValue(undefined);
    vi.spyOn(logger, 'fatal').mockImplementation(() => {});
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation(((code?: string | number | null) => {
      throw new Error(`process.exit(${code ?? ''})`);
    }) as typeof process.exit);

    for (const args of [['agy', '--mode=plan'], ['agy', '--auth', 'cs:work'], ['agy', '--launch-profile', 'work'], ['agy', '--agent-mode', 'plan']]) {
      consoleErrorSpy.mockClear();
      await expect(runBackendSessionCliCommand({
        context: { args, terminalRuntime: null } as any,
        loadNativeTerminal: async () => ({ flavor: 'agy', name: 'Antigravity', logPrefix: '[agy-terminal]', planLaunch: vi.fn() }),
        agentIdForAccountSettings: 'agy',
      })).rejects.toThrow('process.exit(1)');
      expect(consoleErrorSpy).toHaveBeenCalledWith(expect.stringContaining(args[1]!.split('=')[0]!));
    }

    expect(runNativeTerminal).not.toHaveBeenCalled();
  });
});
