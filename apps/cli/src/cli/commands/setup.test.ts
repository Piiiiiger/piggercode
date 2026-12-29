import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CommandContext } from '@/cli/commandRegistry';
import { captureConsoleText } from '@/testkit/logger/captureOutput';

/**
 * `piggercode setup` orchestration, tested where it actually goes wrong.
 *
 * The planner has been tested since it was written; the handler had not been,
 * and every defect that shipped lived here — a relay choice that emitted no
 * command, a failed child that still reported success, and flags that were
 * honoured by the planner and then dropped on the way to `server add`,
 * `relay host install` and `auth login`.
 *
 * Mocks stop at the real boundaries: the spawned child command, the auth owner
 * that decides readiness, relay-profile storage, terminal prompts and agent-CLI
 * probing. Everything between them is the code under test.
 */

type SpawnedCommand = readonly string[];

const spawned: SpawnedCommand[] = [];
const spawnedEnvs: (NodeJS.ProcessEnv | undefined)[] = [];
let installedServices: readonly import('@/daemon/service/cli').DaemonServiceListEntry[] = [];
const defaultService = {
  serverId: 'default',
  name: 'PiggerCode',
  installed: true,
  targetMode: 'default-following',
  platform: 'linux',
  path: '/tmp/piggercode-daemon.default.service',
  label: 'piggercode-daemon.default',
} as import('@/daemon/service/cli').DaemonServiceListEntry;
const relaysOwnService = {
  ...defaultService,
  serverId: 'studio',
  targetMode: 'pinned',
  path: '/tmp/piggercode-daemon.studio.service',
  label: 'piggercode-daemon.studio',
} as import('@/daemon/service/cli').DaemonServiceListEntry;
let daemonStatus: 'running' | 'starting' | 'not-running' = 'running';
/** What the running service answers about the relay, one after the other; the last answer stays. */
let relayConnections: (import('@/daemon/relayConnection').RelayConnection | null)[] = [];
let exitCodeByCommand = new Map<string, number>();
let activeProfile: { serverUrl: string } | null = null;
let readiness: {
  authenticated: boolean;
  machineRegistered: boolean;
  credentialState: 'missing' | 'rejected' | 'valid' | 'unknown';
} = { authenticated: false, machineRegistered: false, credentialState: 'missing' };
let interactive = true;
let relayInstallResultUrl: string | null = null;
let tailscaleStatus: import('@piggercode/cli-common/tailscale').TailscaleStatusSnapshot | null = null;
let tmuxAvailable = true;
let installedAgentIds = new Set<string>();
const installInvocations: string[] = [];
const installFailures = new Set<string>();
const multipleChoiceAnswers: string[] = [];
const multipleSelectionAnswers: string[][] = [];
let multipleSelectionPromptCount = 0;
let multipleSelectionOptions: readonly Readonly<{ id: string; description?: string }>[] = [];
const multipleChoicePrompts: string[] = [];
const promptInputAnswers: string[] = [];

vi.mock('@/utils/spawnHappyCLI', () => ({
  spawnHappyCLI: (args: string[], options?: { env?: NodeJS.ProcessEnv }) => {
    spawned.push([...args]);
    spawnedEnvs.push(options?.env);
    if (args[0] === 'relay' && args[1] === 'host' && args[2] === 'install' && relayInstallResultUrl) {
      activeProfile = { serverUrl: relayInstallResultUrl };
    }
    const code = exitCodeByCommand.get(args.join(' ')) ?? 0;
    if (args.join(' ') === 'service install --yes' && code === 0) installedServices = [defaultService];
    const handlers = new Map<string, (value: number) => void>();
    queueMicrotask(() => handlers.get('exit')?.(code));
    return {
      on(event: string, handler: (value: number) => void) {
        handlers.set(event, handler);
        return this;
      },
    };
  },
}));

vi.mock('@/auth/resolveActiveServerAuthReadiness', () => ({
  resolveActiveServerAuthReadiness: async () => ({
    credentials: readiness.authenticated ? { token: 't' } : null,
    authenticated: readiness.authenticated,
    credentialState: readiness.credentialState,
    unusableReason: readiness.credentialState === 'missing'
      ? 'no-credentials'
      : readiness.credentialState === 'rejected'
        ? 'credentials-rejected'
        : null,
    machineId: readiness.machineRegistered ? 'machine-1' : null,
    machineRegistered: readiness.machineRegistered,
  }),
}));

vi.mock('@/server/serverProfiles', () => ({
  getActiveServerProfile: async () => activeProfile,
}));

vi.mock('@/runtime/managedTools/providerCliResolution', () => ({
  resolveProviderCliCommand: (agentId: string) => (installedAgentIds.has(agentId) ? { command: agentId } : null),
}));

vi.mock('@/runtime/managedTools/invokeProviderCliInstall', () => ({
  invokeProviderCliInstall: async ({ agentId }: { agentId: string }) => {
    installInvocations.push(agentId);
    if (installFailures.has(agentId)) {
      return { ok: false, errorCode: 'install-failed', errorMessage: `${agentId} failed`, logPath: `/tmp/${agentId}.log` };
    }
    installedAgentIds.add(agentId);
    return {
      ok: true,
      alreadyInstalled: false,
      plan: { installMode: 'managed_package' },
      logPath: null,
    };
  },
}));

vi.mock('@/integrations/tailscale/tailscaleStatus', () => ({
  readTailscaleStatusSnapshot: async () => tailscaleStatus,
}));

vi.mock('@/integrations/tmux', () => ({
  isTmuxAvailable: async () => tmuxAvailable,
}));

vi.mock('@/daemon/ownership/daemonServiceInventory', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/daemon/ownership/daemonServiceInventory')>();
  return {
    ...actual,
    resolveInstalledDaemonServiceInventoryForCurrentRelay: async () => installedServices,
  };
});

vi.mock('@/daemon/controlClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/daemon/controlClient')>()),
  inspectDaemonRunningStateAndCleanupStaleState: async () => ({ status: daemonStatus }),
  readDaemonRelayConnection: async () => (relayConnections.length > 1 ? relayConnections.shift() : relayConnections[0]) ?? null,
}));

vi.mock('@/terminal/prompts/promptInput', () => ({
  isInteractiveTerminal: () => interactive,
  promptInput: async () => promptInputAnswers.shift() ?? '',
}));

vi.mock('@/terminal/prompts/promptMultipleChoice', () => ({
  // Enter without an answer takes what setup offers first.
  promptMultipleChoice: async (prompt: string, _options: unknown, config: Readonly<{ defaultId: string }>) => {
    multipleChoicePrompts.push(prompt);
    return multipleChoiceAnswers.shift() ?? config.defaultId;
  },
  promptMultipleSelection: async (_message: string, options: readonly Readonly<{ id: string; description?: string }>[]) => {
    multipleSelectionPromptCount += 1;
    multipleSelectionOptions = options;
    return multipleSelectionAnswers.shift() ?? [];
  },
}));

vi.mock('@/terminal/prompts/promptConfirmYesNo', () => ({
  promptConfirmYesNo: async () => false,
}));

vi.mock('@/ui/openBrowser', () => ({
  openBrowser: async () => false,
}));

const { handleSetupCliCommand } = await import('./setup');

function context(args: readonly string[]): CommandContext {
  return { args: ['setup', ...args], rawArgv: ['setup', ...args], terminalRuntime: null };
}

function commandsRun(): string[] {
  return spawned.map((args) => args.join(' '));
}

let output = captureConsoleText();
let previousExitCode: typeof process.exitCode;

beforeEach(() => {
  spawned.length = 0;
  spawnedEnvs.length = 0;
  multipleChoiceAnswers.length = 0;
  multipleSelectionAnswers.length = 0;
  multipleSelectionPromptCount = 0;
  multipleSelectionOptions = [];
  multipleChoicePrompts.length = 0;
  promptInputAnswers.length = 0;
  exitCodeByCommand = new Map();
  activeProfile = null;
  readiness = { authenticated: false, machineRegistered: false, credentialState: 'missing' };
  interactive = true;
  relayInstallResultUrl = null;
  tailscaleStatus = null;
  tmuxAvailable = true;
  installedAgentIds = new Set(['claude']);
  installInvocations.length = 0;
  installFailures.clear();
  installedServices = [];
  daemonStatus = 'running';
  relayConnections = [{ connected: true, problem: null }];
  previousExitCode = process.exitCode;
  process.exitCode = undefined;
  output = captureConsoleText();
});

afterEach(() => {
  output.restore();
  process.exitCode = previousExitCode;
});

describe('piggercode setup — choosing a relay', () => {
  it('offers the built-in relay first where this computer names one', async () => {
    await handleSetupCliCommand(context([]));

    const prompt = multipleChoicePrompts.join('\n');
    expect(prompt).toContain('https://relay.example.test');
    expect(prompt).toContain('(recommended)');
    expect(commandsRun().some((command) => command.startsWith('relay host install --use'))).toBe(false);
  });

  it('offers only relays that exist: without a built-in one, Enter hosts the relay here', async () => {
    vi.stubEnv('PIGGERCODE_BUILTIN_RELAY_URL', '');
    vi.resetModules();
    try {
      const { handleSetupCliCommand: handleSetupWithoutBuiltinRelay } = await import('./setup');
      await handleSetupWithoutBuiltinRelay(context([]));

      expect(multipleChoicePrompts.join('\n')).not.toMatch(/recommended|PIGGERCODE_BUILTIN_RELAY_URL|relay\.invalid/);
      expect(commandsRun()[0]).toBe('relay host install --use');

      await handleSetupWithoutBuiltinRelay(context(['--help']));
      expect(output.text()).toContain('--this-computer');
      expect(output.text()).not.toContain('--cloud');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('switches a machine pointed at a custom relay back to Cloud before signing in', async () => {
    activeProfile = { serverUrl: 'https://relay.example.com' };

    await handleSetupCliCommand(context(['--cloud']));

    expect(commandsRun()).toEqual(['server use cloud', 'service install --yes', expect.stringMatching(/^auth login/)]);
    expect(process.exitCode).toBeUndefined();
  });

  it('does not touch relay selection on a machine that has none', async () => {
    await handleSetupCliCommand(context(['--cloud']));

    expect(commandsRun()).toEqual(['service install --yes', expect.stringMatching(/^auth login/)]);
  });

  it('adds and activates a relay the user already runs', async () => {
    await handleSetupCliCommand(context(['--relay', 'https://relay.example.com']));

    expect(commandsRun()).toEqual([
      'server add --server-url https://relay.example.com --name relay.example.com --use',
      'service install --yes',
      expect.stringMatching(/^auth login/),
    ]);
    expect(spawnedEnvs.map((env) => env?.PIGGERCODE_DEFER_SERVER_SELECTION_FOLLOW_UP)).toEqual(['1', undefined, undefined]);
  });

  it('installs a relay on this computer and lets the install own relay selection', async () => {
    relayInstallResultUrl = 'https://studio.example.ts.net';

    await handleSetupCliCommand(context(['--this-computer']));

    expect(commandsRun()).toEqual(['relay host install --use', 'service install --yes', expect.stringMatching(/^auth login/)]);
    expect(spawnedEnvs[0]?.PIGGERCODE_DEFER_SERVER_SELECTION_FOLLOW_UP).toBe('1');
  });
});

describe('piggercode setup — the background service', () => {
  it('leaves the service of this relay as it is', async () => {
    installedServices = [defaultService];

    await handleSetupCliCommand(context(['--relay', 'https://relay.example.com']));

    expect(commandsRun()).not.toContain('service install --yes');
    expect(commandsRun().at(-1)).toMatch(/^auth login/);
  });

  it('signs in all the same when the service cannot be installed, and does not call the computer connected', async () => {
    exitCodeByCommand.set('service install --yes', 1);

    await handleSetupCliCommand(context(['--relay', 'https://relay.example.com']));

    expect(output.text()).toContain('piggercode daemon start');
    expect(output.text()).not.toContain('Computer connected');
    expect(commandsRun().at(-1)).toMatch(/^auth login/);
    expect(process.exitCode).toBeUndefined();
  });

  it.each([
    { status: 'not-running', said: 'its background service is not running' },
    { status: 'starting', said: 'its background service is still starting' },
  ] as const)('does not call the computer connected while its daemon is $status, whichever service the relay has', async ({ status, said }) => {
    installedServices = [relaysOwnService];
    daemonStatus = status;

    await handleSetupCliCommand(context(['--relay', 'https://relay.example.com']));

    expect(output.text()).not.toContain('Computer connected');
    expect(output.text()).toContain(said);
    expect(output.text()).toContain('piggercode service status');
  });

  it('says why the service is not connected, whatever this shell can reach', async () => {
    relayConnections = [{ connected: false, problem: null }, { connected: false, problem: 'unable to get local issuer certificate' }];

    await handleSetupCliCommand(context(['--relay', 'https://relay.example.com']));

    expect(output.text()).not.toContain('Computer connected');
    expect(output.text()).toContain('its background service is not connected to the relay: unable to get local issuer certificate');
    expect(output.text()).toContain('piggercode status');
  });

  it('waits for the service to reach the relay before it calls the computer connected', async () => {
    relayConnections = [{ connected: false, problem: null }, { connected: false, problem: null }, { connected: true, problem: null }];

    await handleSetupCliCommand(context(['--relay', 'https://relay.example.com']));

    expect(output.text()).toContain('Computer connected');
    expect(output.text()).not.toContain('not connected');
  });

  it('claims no connection the service does not confirm', async () => {
    relayConnections = [null];

    await handleSetupCliCommand(context(['--relay', 'https://relay.example.com']));

    expect(output.text()).not.toContain('Computer connected');
    expect(output.text()).not.toContain('not connected');
    expect(output.text()).toContain('its background service is running');
  });

  it.each([
    { run: 'a person', args: [] },
    { run: '--yes', args: ['--yes'] },
  ])('starts the service again when setup runs again on a computer that is signed in ($run)', async ({ args }) => {
    activeProfile = { serverUrl: 'https://relay.example.com' };
    readiness = { authenticated: true, machineRegistered: true, credentialState: 'valid' };
    installedServices = [defaultService];
    exitCodeByCommand.set('auth login --wait-timeout 300 --no-daemon-start', 1);

    await handleSetupCliCommand(context(args));

    expect(commandsRun()).toEqual(['auth login --wait-timeout 300 --no-daemon-start']);
    expect(output.text()).not.toContain('Computer connected');
    expect(process.exitCode).toBe(1);
  });

  it.each([
    { run: 'a person', args: [] },
    { run: '--yes', args: ['--yes'] },
  ])('installs a service that is still missing when setup runs again on a computer that is signed in ($run)', async ({ args }) => {
    activeProfile = { serverUrl: 'https://relay.example.com' };
    readiness = { authenticated: true, machineRegistered: true, credentialState: 'valid' };

    await handleSetupCliCommand(context(args));

    expect(commandsRun()[0]).toBe('service install --yes');
    expect(process.exitCode).toBeUndefined();
  });
});

describe('piggercode setup — what the first session still needs', () => {
  it('points to the accounts, and to tmux where it is missing', async () => {
    await handleSetupCliCommand(context(['--cloud']));
    expect(output.text()).toContain('Settings → Accounts & usage');
    expect(output.text()).not.toContain('tmux');

    tmuxAvailable = false;
    await handleSetupCliCommand(context(['--cloud']));
    expect(output.text()).toContain('tmux');
  });
});

describe('piggercode setup — readiness', () => {
  it('re-enters the idempotent auth owner so a fully configured machine can reconcile its service', async () => {
    activeProfile = { serverUrl: 'https://api.happier.dev' };
    readiness = { authenticated: true, machineRegistered: true, credentialState: 'valid' };

    installedServices = [defaultService];

    await handleSetupCliCommand(context([]));

    expect(commandsRun()).toEqual(['auth login --wait-timeout 300 --no-daemon-start']);
    expect(output.text()).not.toContain('already set up');
  });

  it('keeps configured re-entry incomplete when service reconciliation still fails', async () => {
    activeProfile = { serverUrl: 'https://api.happier.dev' };
    readiness = { authenticated: true, machineRegistered: true, credentialState: 'valid' };
    installedServices = [defaultService];
    exitCodeByCommand.set('auth login --wait-timeout 300 --no-daemon-start', 1);

    await handleSetupCliCommand(context([]));

    expect(commandsRun()).toEqual(['auth login --wait-timeout 300 --no-daemon-start']);
    expect(output.text()).not.toContain('Start your first session');
    expect(process.exitCode).toBe(1);
  });

  it('does not call a machine with rejected credentials already set up', async () => {
    activeProfile = { serverUrl: 'https://api.happier.dev' };
    readiness = { authenticated: false, machineRegistered: true, credentialState: 'rejected' };
    multipleChoiceAnswers.push('cloud');

    await handleSetupCliCommand(context([]));

    expect(output.text()).not.toContain('already set up');
    expect(commandsRun().some((command) => command.startsWith('auth login'))).toBe(true);
  });

  it('does not call a machine with no registered machine identity already set up', async () => {
    activeProfile = { serverUrl: 'https://api.happier.dev' };
    readiness = { authenticated: true, machineRegistered: false, credentialState: 'valid' };

    await handleSetupCliCommand(context([]));

    expect(output.text()).not.toContain('already set up');
    expect(commandsRun()).toEqual(['service install --yes', expect.stringMatching(/^auth login/)]);
  });

  it('keeps an unavailable relay and stored credentials without starting another sign-in', async () => {
    activeProfile = { serverUrl: 'https://temporarily-unavailable.example.com' };
    readiness = { authenticated: false, machineRegistered: true, credentialState: 'unknown' };

    await handleSetupCliCommand(context([]));

    expect(commandsRun()).toEqual([]);
    expect(output.text()).toContain('temporarily-unavailable.example.com');
    expect(output.text()).toContain('piggercode setup --relay');
    expect(process.exitCode).toBe(1);
  });

  it('repairs a loopback profile with valid credentials without claiming browser or Tailscale work', async () => {
    activeProfile = { serverUrl: 'http://127.0.0.1:52753' };
    readiness = { authenticated: true, machineRegistered: false, credentialState: 'valid' };
    installedServices = [defaultService];

    await handleSetupCliCommand(context([]));

    expect(commandsRun()).toEqual(['auth login --wait-timeout 300 --no-daemon-start']);
    expect(output.text().toLowerCase()).not.toContain('browser');
    expect(output.text().toLowerCase()).not.toContain('tailscale');
  });

  it('offers catalog-backed agent installation, installs the explicit choice, and re-detects it', async () => {
    installedAgentIds.clear();
    multipleSelectionAnswers.push(['codex']);

    await handleSetupCliCommand(context(['--cloud']));

    expect(installInvocations).toEqual(['codex']);
    expect(multipleSelectionOptions.find((option) => option.id === 'codex')?.description).toContain('PiggerCode-managed');
    expect(output.text()).toContain('Installed OpenAI Codex CLI');
    expect(output.text()).toContain('New session');
    expect(output.text()).toContain('piggercode codex');
    expect(output.text()).not.toContain('still need a coding agent');
  });

  it('does not force an agent upsell when one is already installed', async () => {
    await handleSetupCliCommand(context(['--cloud']));

    expect(multipleSelectionPromptCount).toBe(0);
    expect(output.text()).toContain('piggercode claude');
  });

  it('preserves install diagnostics and marks setup incomplete when a selected agent fails', async () => {
    installedAgentIds.clear();
    multipleSelectionAnswers.push(['codex']);
    installFailures.add('codex');

    await handleSetupCliCommand(context(['--cloud']));

    expect(output.text()).toContain('codex failed');
    expect(output.text()).toContain('/tmp/codex.log');
    expect(output.text()).toContain('Setup stopped');
    expect(process.exitCode).toBe(1);
  });

  it('keeps successful selections installed when another selected agent fails', async () => {
    installedAgentIds.clear();
    multipleSelectionAnswers.push(['claude', 'codex']);
    installFailures.add('codex');

    await handleSetupCliCommand(context(['--cloud']));

    expect(installInvocations).toEqual(['claude', 'codex']);
    expect(installedAgentIds.has('claude')).toBe(true);
    expect(output.text()).toContain('Installed Claude');
    expect(output.text()).toContain('codex failed');
    expect(process.exitCode).toBe(1);
  });
});

describe('piggercode setup — a relay only this computer can reach', () => {
  it('reports the address the install actually selected instead of assuming a running tailnet was published', async () => {
    relayInstallResultUrl = 'http://127.0.0.1:3005';
    tailscaleStatus = {
      backendState: 'Running',
      authUrl: null,
      dnsName: 'studio.example.ts.net',
      tailnetName: 'example.ts.net',
      tailscaleIps: ['100.64.0.1'],
      loggedIn: true,
      running: true,
      daemonReachable: true,
    };

    await handleSetupCliCommand(context(['--this-computer']));

    expect(output.text()).toContain('reachable from this computer only');
    expect(output.text()).not.toContain('this actual computer or VM');
    expect(output.text()).not.toContain('Tailscale on both devices');
    expect(output.text()).not.toContain('headless VM');
    expect(output.text()).not.toContain('Your phone reaches this relay');
  });

  it('lets the auth owner choose and explain the usable sign-in route', async () => {
    relayInstallResultUrl = 'http://127.0.0.1:3005';

    await handleSetupCliCommand(context(['--this-computer']));

    const authCommand = commandsRun().find((command) => command.startsWith('auth login'));
    expect(authCommand).not.toContain('--method');
    expect(output.text().toLowerCase()).not.toContain('signing in from');
  });

  it('leaves the choice of sign-in route open once the relay is reachable', async () => {
    relayInstallResultUrl = 'https://studio.example.ts.net';

    await handleSetupCliCommand(context(['--this-computer']));

    const authCommand = commandsRun().find((command) => command.startsWith('auth login'));
    expect(authCommand).not.toContain('--method');
  });
});

describe('piggercode setup — handing the terminal back', () => {
  it('bounds the sign-in wait so setup cannot own the terminal forever', async () => {
    await handleSetupCliCommand(context(['--cloud']));

    expect(commandsRun().at(-1)).toMatch(/^auth login .*--wait-timeout \d+/);
  });

  it('reports a failed step as a failure and runs nothing after it', async () => {
    activeProfile = { serverUrl: 'https://relay.example.com' };
    exitCodeByCommand.set('server use cloud', 1);

    await handleSetupCliCommand(context(['--cloud']));

    expect(commandsRun()).toEqual(['server use cloud']);
    expect(process.exitCode).toBe(1);
  });

  it('does not claim setup complete when authentication reports incomplete service reconciliation', async () => {
    exitCodeByCommand.set('auth login --wait-timeout 300 --no-daemon-start', 1);

    await handleSetupCliCommand(context(['--cloud']));

    expect(commandsRun()).toEqual(['service install --yes', 'auth login --wait-timeout 300 --no-daemon-start']);
    expect(output.text()).not.toContain('Start your first session');
    expect(process.exitCode).toBe(1);
  });
});

describe('piggercode setup — unattended runs (--yes)', () => {
  it('does the relay work it can and stops at the sign-in a person has to approve', async () => {
    activeProfile = { serverUrl: 'https://relay.example.com' };

    await handleSetupCliCommand(context(['--cloud', '--yes']));

    expect(commandsRun()).toEqual(['server use cloud', 'service install --yes']);
    expect(output.text()).toContain('piggercode auth login');
    // Setup did not finish, and the installer reads a zero exit as "you're ready".
    expect(process.exitCode).toBe(1);
  });

  it('adds a relay the user already runs without stopping to ask for a profile name', async () => {
    // `server add` demands `--name` the moment it cannot prompt, and prompts for
    // one whenever it can — which is how an unattended setup stopped dead on a
    // question nobody was there to answer.
    await handleSetupCliCommand(context(['--relay', 'https://relay.example.com', '--yes']));

    expect(commandsRun()).toEqual([
      'server add --server-url https://relay.example.com --name relay.example.com --use',
      'service install --yes',
    ]);
    expect(process.exitCode).toBe(1);
  });

  it('finishes on a computer whose sign-in the relay still accepts, because nobody has to approve anything', async () => {
    readiness = { authenticated: true, machineRegistered: false, credentialState: 'valid' };

    await handleSetupCliCommand(context(['--relay', 'https://relay.example.com', '--yes']));

    expect(commandsRun()).toEqual([
      'server add --server-url https://relay.example.com --name relay.example.com --use',
      'service install --yes',
      expect.stringMatching(/^auth login/),
    ]);
    expect(output.text()).toContain('Computer connected');
    expect(process.exitCode).toBeUndefined();
  });

  it('installs a relay on this computer and still stops before signing in', async () => {
    relayInstallResultUrl = 'https://studio.example.ts.net';

    await handleSetupCliCommand(context(['--this-computer', '--yes']));

    expect(commandsRun()).toEqual(['relay host install --use', 'service install --yes']);
    expect(process.exitCode).toBe(1);
  });

  it('never spawns a child that could stop on a question', async () => {
    // A script that runs `piggercode setup --yes` from a shell still has a
    // controlling terminal, so a child asked to decide for itself will happily
    // prompt into a terminal nobody is watching.
    await handleSetupCliCommand(context(['--relay', 'https://relay.example.com', '--yes']));

    expect(spawnedEnvs).not.toEqual([]);
    for (const env of spawnedEnvs) {
      expect(env?.PIGGERCODE_NONINTERACTIVE).toBe('1');
      // Handing a child a bare environment is how a spawned CLI loses its PATH
      // and fails for a reason that has nothing to do with setup.
      expect(env?.PATH ?? env?.Path).toBe(process.env.PATH ?? process.env.Path);
    }
  });

  it('leaves an interactive run\'s children free to ask their own questions', async () => {
    await handleSetupCliCommand(context(['--relay', 'https://relay.example.com']));

    for (const env of spawnedEnvs) {
      expect(env?.PIGGERCODE_NONINTERACTIVE).not.toBe('1');
    }
  });

  it('chooses no relay for a run that named none', async () => {
    await handleSetupCliCommand(context(['--yes']));

    expect(commandsRun()).toEqual([]);
    expect(output.text()).toContain('--this-computer');
    expect(process.exitCode).toBe(1);
  });

  it('does the work even when the terminal is gone, because --yes said so', async () => {
    interactive = false;

    await handleSetupCliCommand(context(['--cloud', '--yes']));

    expect(commandsRun()).toEqual(['service install --yes']);
    expect(output.text()).toContain('piggercode auth login');
    expect(process.exitCode).toBe(1);
  });
});

describe('piggercode setup — unattended and malformed invocations', () => {
  it('creates nothing when there is no terminal to ask in', async () => {
    interactive = false;

    await handleSetupCliCommand(context([]));

    expect(commandsRun()).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it('creates nothing for --non-interactive even when a relay was named', async () => {
    activeProfile = { serverUrl: 'https://relay.example.com' };

    await handleSetupCliCommand(context(['--cloud', '--non-interactive']));

    expect(commandsRun()).toEqual([]);
    expect(output.text()).toContain('--yes');
    expect(process.exitCode).toBe(1);
  });

  it('refuses --yes together with --non-interactive', async () => {
    await handleSetupCliCommand(context(['--cloud', '--yes', '--non-interactive']));

    expect(commandsRun()).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it('refuses two different answers to the relay question', async () => {
    await handleSetupCliCommand(context(['--cloud', '--relay', 'https://relay.example.com']));

    expect(commandsRun()).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it('refuses an option it does not know instead of ignoring it', async () => {
    await handleSetupCliCommand(context(['--this-comptuer']));

    expect(commandsRun()).toEqual([]);
    expect(process.exitCode).toBe(1);
  });
});
