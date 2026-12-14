import { afterEach, describe, expect, it, vi } from 'vitest';

import { handleCodexCliCommand } from './command';
import * as authModule from '@/ui/auth';
import * as runCodexModule from '@/backends/codex/runCodex';
import { captureConsoleText } from '@/testkit/logger/captureOutput';
import { type Credentials } from '@/persistence';
import * as persistenceModule from '@/persistence';

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.PIGGERCODE_SESSION_CONNECTED_SERVICES_BINDINGS_JSON;
});

/**
 * The terminal already runs on a Codex account its PiggerCode parent chose (the bindings are in its environment), so
 * a direct launch does not choose one. Tests about other parts of a direct launch start this way: with no account, a
 * direct Codex launch does not start (it never runs on the machine's own CLI login).
 */
function runsOnInheritedCodexAccount(): void {
  process.env.PIGGERCODE_SESSION_CONNECTED_SERVICES_BINDINGS_JSON = JSON.stringify({
    v: 1,
    bindingsByServiceId: { 'openai-codex': { source: 'connected', selection: 'profile', profileId: 'work' } },
  });
}

describe('handleCodexCliCommand', () => {
  const prevAccountSettingsMode = process.env.PIGGERCODE_ACCOUNT_SETTINGS_MODE;

  afterEach(() => {
    if (typeof prevAccountSettingsMode === 'string') {
      process.env.PIGGERCODE_ACCOUNT_SETTINGS_MODE = prevAccountSettingsMode;
    } else {
      delete process.env.PIGGERCODE_ACCOUNT_SETTINGS_MODE;
    }
  });

  it('exits when --happy-starting-mode is invalid', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit:${code ?? 0}`);
    }) as any);
    const output = captureConsoleText();

    try {
      await expect(
        handleCodexCliCommand({
          args: ['--happy-starting-mode', 'nope'],
          terminalRuntime: null,
        } as any),
      ).rejects.toThrow('exit:1');
      expect(output.text()).toContain('Invalid --happy-starting-mode');
    } finally {
      exitSpy.mockRestore();
      output.restore();
    }
  });

  it('passes valid starting mode and resume/session flags to runCodex', async () => {
    runsOnInheritedCodexAccount();
    process.env.PIGGERCODE_ACCOUNT_SETTINGS_MODE = 'never';
    const credentials: Credentials = { token: 't', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } };
    vi.spyOn(persistenceModule, 'readCredentials').mockResolvedValue(null);
    const authSpy = vi.spyOn(authModule, 'authAndSetupMachineIfNeeded').mockResolvedValue({ credentials } as any);
    const runSpy = vi.spyOn(runCodexModule, 'runCodex').mockResolvedValue();

    await handleCodexCliCommand({
      args: ['--happy-starting-mode', 'remote', '--existing-session', 'sid-1', '--resume', 'resume-1'],
      terminalRuntime: null,
    } as any);

    expect(authSpy).toHaveBeenCalledTimes(1);
    expect(runSpy).toHaveBeenCalledWith(expect.objectContaining({
      credentials,
      existingSessionId: 'sid-1',
      resume: 'resume-1',
      startingMode: 'remote',
    }));
  });

  it('ignores missing values for existing-session/resume flags', async () => {
    runsOnInheritedCodexAccount();
    process.env.PIGGERCODE_ACCOUNT_SETTINGS_MODE = 'never';
    const credentials: Credentials = { token: 't', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } };
    vi.spyOn(persistenceModule, 'readCredentials').mockResolvedValue(null);
    vi.spyOn(authModule, 'authAndSetupMachineIfNeeded').mockResolvedValue({ credentials } as any);
    const runSpy = vi.spyOn(runCodexModule, 'runCodex').mockResolvedValue();

    await handleCodexCliCommand({
      args: ['--existing-session', '--resume', '--happy-starting-mode', 'local'],
      terminalRuntime: null,
    } as any);

    expect(runSpy).toHaveBeenCalledWith(expect.objectContaining({
      existingSessionId: undefined,
      resume: undefined,
      startingMode: 'local',
    }));
  });

  it('forwards explicit working directory aliases to runCodex', async () => {
    runsOnInheritedCodexAccount();
    process.env.PIGGERCODE_ACCOUNT_SETTINGS_MODE = 'never';
    const credentials: Credentials = { token: 't', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } };
    vi.spyOn(persistenceModule, 'readCredentials').mockResolvedValue(null);
    vi.spyOn(authModule, 'authAndSetupMachineIfNeeded').mockResolvedValue({ credentials } as any);
    const runSpy = vi.spyOn(runCodexModule, 'runCodex').mockResolvedValue();

    await handleCodexCliCommand({
      args: ['-C', '/tmp/from-short-flag', '--cd', '/tmp/from-long-flag'],
      terminalRuntime: null,
    } as any);

    expect(runSpy).toHaveBeenCalledWith(expect.objectContaining({
      credentials,
      directory: '/tmp/from-long-flag',
    }));
  });

  it('preserves Codex-native args while consuming PiggerCode session flags', async () => {
    runsOnInheritedCodexAccount();
    process.env.PIGGERCODE_ACCOUNT_SETTINGS_MODE = 'never';
    const credentials: Credentials = { token: 't', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } };
    vi.spyOn(persistenceModule, 'readCredentials').mockResolvedValue(null);
    vi.spyOn(authModule, 'authAndSetupMachineIfNeeded').mockResolvedValue({ credentials } as any);
    const runSpy = vi.spyOn(runCodexModule, 'runCodex').mockResolvedValue();

    await handleCodexCliCommand({
      args: ['--permission-mode', 'yolo', 'resume', '--all'],
      terminalRuntime: null,
    } as any);

    expect(runSpy).toHaveBeenCalledWith(expect.objectContaining({
      credentials,
      permissionMode: 'yolo',
      codexArgs: ['resume', '--all'],
    }));
  });

  it('passes lowercase -v through as a Codex-native argument', async () => {
    runsOnInheritedCodexAccount();
    process.env.PIGGERCODE_ACCOUNT_SETTINGS_MODE = 'never';
    const credentials: Credentials = { token: 't', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } };
    vi.spyOn(persistenceModule, 'readCredentials').mockResolvedValue(null);
    vi.spyOn(authModule, 'authAndSetupMachineIfNeeded').mockResolvedValue({ credentials } as any);
    const runSpy = vi.spyOn(runCodexModule, 'runCodex').mockResolvedValue();

    await handleCodexCliCommand({
      args: ['-v'],
      terminalRuntime: null,
    } as any);

    expect(runSpy).toHaveBeenCalledWith(expect.objectContaining({
      credentials,
      codexArgs: ['-v'],
    }));
  });
});
