import { randomUUID } from 'node:crypto';

import { readNewestSessionConfigOptionOverridesMetadataStateV1, type SessionConfigOptionOverridesMetadataStateV1 } from '@piggercode/agents';
import {
  readSpawnConfigOptionOverrideValue,
  type AgyAccountAssignmentV1,
  type AuditAgentId,
  type TerminalAccountAssignmentV1,
} from '@piggercode/protocol';

import {
  createNativeTerminalAuditHost,
  type NativeTerminalAuditLaunchWiring,
} from '@/agent/auditDiscussion/createNativeTerminalAuditHost';
import { createSessionMetadata, type BackendFlavor } from '@/agent/runtime/createSessionMetadata';
import { createStartupMetadataOverrides } from '@/agent/runtime/createStartupMetadataOverrides';
import { initializeBackendApiContext } from '@/agent/runtime/initializeBackendApiContext';
import { initializeBackendRunSession } from '@/agent/runtime/initializeBackendRunSession';
import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import type { Metadata, PermissionMode } from '@/api/types';
import { initialMachineMetadata } from '@/daemon/machine/metadata';
import { clearPendingFirstInputFromEnv, readPendingFirstInputFromEnv } from '@/daemon/spawn/pendingFirstInput';
import type { Credentials } from '@/persistence';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import type { TerminalRuntimeFlags } from '@/terminal/runtime/terminalRuntimeFlags';
import { logger } from '@/ui/logger';

import type { NativeTerminalAccountSettings } from './nativeTerminalActivityReporter';
import {
  runNativeTerminalSession,
  type NativeTerminalCliSpec,
  type NativeTerminalCliSwitcher,
} from './runNativeTerminalSession';

export type NativeTerminalLaunch = NativeTerminalCliSpec & Readonly<{
  /** What the session records from the start, such as the conversation it opens. */
  metadata: Readonly<Partial<Metadata>>;
  /** Replaces the CLI while the session runs, for a provider that can (agy moving to another login). */
  switcher?: NativeTerminalCliSwitcher;
}>;

/** What the new-session screen chose for the CLI; the provider passes each as the CLI's own flag. */
export type NativeTerminalControls = Readonly<{
  permissionMode: PermissionMode | null;
  /** An agent mode, such as Claude's plan mode. */
  agentModeId: string | null;
  modelId: string | null;
  /** The screen's other choices by option id, such as Codex's thinking and speed. */
  configOptionOverrides: SessionConfigOptionOverridesMetadataStateV1 | null;
}>;

/** What a CLI needs to run as a 「终端」 session. */
export type NativeTerminalProvider = Readonly<{
  flavor: BackendFlavor;
  /** The CLI's name in messages, e.g. "Claude Code". */
  name: string;
  logPrefix: string;
  planLaunch: (params: Readonly<{
    directory: string;
    /** The conversation to reopen, when the session has one. */
    resumeId: string | null;
    /** What the user typed when creating the session; the CLI gets it as its first prompt. */
    firstPrompt: string | null;
    controls: NativeTerminalControls;
    agyAccountAssignment?: AgyAccountAssignmentV1 | null;
    terminalAccountAssignment?: TerminalAccountAssignmentV1 | null;
    /** Session-scoped local audit coordinator wiring (MCP/HTTP fence + prompt file). */
    audit?: NativeTerminalAuditLaunchWiring;
    /** Mints a new childEpoch + token fence when replacing the CLI in-place on account switch. */
    rotateAuditWiring?: () => Promise<NativeTerminalAuditLaunchWiring>;
    /**
     * The account's settings as last read; the first read has finished before planLaunch runs. For a
     * launch that honors one of them, such as Claude's model lookups.
     */
    getAccountSettings?: () => NativeTerminalAccountSettings['settings'] | null;
  }>) => NativeTerminalLaunch | Promise<NativeTerminalLaunch>;
}>;

export type RunNativeTerminalOptions = Readonly<{
  provider: NativeTerminalProvider;
  credentials: Credentials;
  startedBy: 'daemon' | 'terminal';
  existingSessionId?: string;
  resumeId?: string;
  /** The session-control flags the daemon passed (`--permission-mode`, `--agent-mode`, `--model`). */
  controls: Omit<NativeTerminalControls, 'configOptionOverrides'>;
  terminalRuntime: TerminalRuntimeFlags | null;
}>;

/**
 * Runs a 「终端」 session: the provider's own CLI in this terminal, as if typed into a shell.
 * PiggerCode adds no system prompt, MCP server, hooks or settings; it only registers the session
 * (so the app lists, shows and stops it) and follows the conversation's id and title.
 */
export async function runNativeTerminal(opts: RunNativeTerminalOptions): Promise<void> {
  // The daemon hands over the text typed in the new-session screen. A terminal types it into the
  // CLI, so take it before the session bootstrap would queue it as a chat message nobody reads.
  const firstPrompt = takeNativeTerminalFirstPrompt(process.env);
  const directory = process.cwd();
  const { api, machineId } = await initializeBackendApiContext({
    credentials: opts.credentials,
    machineMetadata: initialMachineMetadata,
  });
  const { state, metadata } = createSessionMetadata({
    flavor: opts.provider.flavor,
    machineId,
    directory,
    startedBy: opts.startedBy,
    terminalRuntime: opts.terminalRuntime,
  });
  const accountSettings = accountSettingsReader(opts.credentials, opts.provider.logPrefix);
  const configOptionOverrides = readNewestSessionConfigOptionOverridesMetadataStateV1(
    metadata as Record<string, unknown>,
  );
  const auditHost = await createNativeTerminalAuditHost().catch((error) => {
    logger.infoFile(`${opts.provider.logPrefix} Could not start local audit host`, error);
    return null;
  });

  try {
    // A local cache read (the relay refresh goes on in the background): a launch that honors the
    // account's settings must not start before they are known.
    await accountSettings.firstRead;
    const launch = await opts.provider.planLaunch({
      directory,
      resumeId: opts.resumeId?.trim() || null,
      firstPrompt,
      controls: {
        ...opts.controls,
        // The daemon hands these over in the environment; the session metadata has just taken them.
        configOptionOverrides,
      },
      agyAccountAssignment: metadata.agyAccountAssignmentV1 ?? null,
      terminalAccountAssignment: metadata.terminalAccountAssignmentV1 ?? null,
      ...(auditHost
        ? {
            audit: auditHost.launchWiring,
            rotateAuditWiring: () => auditHost.rotateChildEpoch(),
          }
        : {}),
      getAccountSettings: () => accountSettings.read()?.settings ?? null,
    });
    const { session } = await initializeBackendRunSession({
      api,
      sessionTag: randomUUID(),
      metadata: { ...metadata, ...launch.metadata, nativeTerminal: true },
      state,
      ...(opts.existingSessionId ? { existingSessionId: opts.existingSessionId } : {}),
      uiLogPrefix: opts.provider.logPrefix,
      startupMetadataOverrides: createStartupMetadataOverrides({}),
      // A chat session reopened as a terminal: its chat runtime record no longer describes it, and
      // it would name the conversation to resume ahead of the one the terminal writes.
      metadataKeysToUnsetOnAttach: ['agentRuntimeDescriptorV1'],
    });

    if (auditHost) {
      const reasoningEffortRaw = readSpawnConfigOptionOverrideValue(
        configOptionOverrides,
        'reasoning_effort',
      );
      await auditHost.bindSession({
        session,
        credentials: opts.credentials,
        cwd: directory,
        primaryAgentId: opts.provider.flavor as AuditAgentId,
        initialMetadata: metadata,
        getAccountSettings: () => accountSettings.read()?.settings ?? null,
        primaryModelInfo: {
          modelId: opts.controls.modelId,
          reasoningEffort: typeof reasoningEffortRaw === 'string' ? reasoningEffortRaw : null,
        },
      });
    }

    await launch.beforeStart?.();
    await launch.beforeSpawn?.();
    await runNativeTerminalSession({
      session,
      cli: launch.cli,
      cwd: directory,
      env: launch.env,
      follow: launch.follow,
      ...(launch.switcher ? { switcher: launch.switcher } : {}),
      agentId: opts.provider.flavor,
      notifications: {
        agentName: opts.provider.name,
        pushSender: api.push(),
      },
      readAccountSettings: accountSettings.read,
      process,
      exit: (code) => process.exit(code),
      holdFailedExit: (exitCode) => holdFailedExitUntilEnter(opts.provider.name, exitCode),
      ...(auditHost
        ? {
            isAuditBusy: () => auditHost.isBusy(),
            onTurnFinished: () => auditHost.noteUserTurn(),
            onDisposeSessionResources: () => auditHost.dispose(),
          }
        : {}),
      logPrefix: opts.provider.logPrefix,
    });
  } catch (error) {
    await auditHost?.dispose().catch(() => undefined);
    throw error;
  }
}

/**
 * The account's settings, as last read: each look also refreshes them in the background (cached
 * between reads, fetched at most once per cache lifetime), so a notification or the unused check never
 * waits for the relay. `firstRead` settles once the first look has read the cached settings. Used: the
 * notification choices, the unused limit, the audit host, and what a provider's launch honors (Claude's
 * model lookups); the CLI gets none of the account's settings in its own configuration.
 */
function accountSettingsReader(credentials: Credentials, logPrefix: string): Readonly<{
  read: () => NativeTerminalAccountSettings | null;
  firstRead: Promise<void>;
}> {
  const refresh = (): Promise<void> => {
    const bootstrapped = bootstrapAccountSettingsContext({ credentials, mode: 'fast' });
    void bootstrapped
      .then((context) => context.whenRefreshed)
      .catch((error) => {
        logger.infoFile(`${logPrefix} Could not refresh the account settings`, serializeAxiosErrorForLog(error));
      });
    // Failures are logged above; a reader without settings reads null.
    return bootstrapped.then(() => undefined, () => undefined);
  };
  const firstRead = refresh();
  return {
    firstRead,
    read: () => {
      void refresh();
      const snapshot = getActiveAccountSettingsSnapshot();
      return snapshot && snapshot.source !== 'none'
        ? { settings: snapshot.settings, settingsSecretsReadKeys: snapshot.settingsSecretsReadKeys }
        : null;
    },
  };
}

export function takeNativeTerminalFirstPrompt(env: NodeJS.ProcessEnv): string | null {
  const pending = readPendingFirstInputFromEnv(env);
  clearPendingFirstInputFromEnv(env);
  const text = pending?.text ?? '';
  return text.trim() ? text : null;
}

async function holdFailedExitUntilEnter(name: string, exitCode: number): Promise<void> {
  if (!process.stdin.isTTY) return;
  process.stdout.write(`\r\n${name} exited with code ${exitCode}. Press Enter to close this terminal.\r\n`);
  await new Promise<void>((resolve) => {
    process.stdin.resume();
    process.stdin.once('data', () => resolve());
  });
  process.stdin.pause();
}
