import { hostname } from 'node:os';
import { resolve } from 'node:path';

import { AGENTS_CORE, type AgentId } from '@piggercode/agents';
import { mergeSpawnConfigOptionAliases, type SessionSpawnNewInput } from '@piggercode/protocol';

import { isPermissionMode } from '@/api/types';
import { requireCatalogEntry } from '@/backends/catalog';
import { normalizeActionExecuteResult } from '@/cli/commands/session/shared/normalizeActionExecuteResult';
import {
  isApprovalRequestCreatedResult,
  type ApprovalRequestCreatedResult,
} from '@/cli/commands/session/shared/tryHandleApprovalRequestCreated';
import {
  resolveConnectedServicesLaunchAuthWithInventory,
  type ConnectedServicesLaunchAuthIntent,
} from '@/cli/connectedServicesLaunchAuth';
import { readSettings, type Credentials } from '@/persistence';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { isActionApprovalRequiredByEnv } from '@/settings/actionsSettings';
import { collectProfileStartVariables, type SecretPromptFn } from '@/settings/profiles/buildProfileEnvOverlay';
import { readProfilesFromAccountSettings } from '@/settings/profiles/readProfilesFromAccountSettings';
import { resolveProfileForAgent } from '@/settings/profiles/resolveProfileForAgent';

/** What the start itself takes (`session.spawn_new`), without what `CliSessionStart` names in its own words. */
export type CliSessionStartInput = Readonly<Omit<
  SessionSpawnNewInput,
  'agentId' | 'backend' | 'target' | 'backendTarget' | 'backendTargetKey' | 'profileId'
>>;

/** A session the command line was asked to start. */
export type CliSessionStart = Readonly<{
  agentId: AgentId;
  input: CliSessionStartInput;
  /** The launch profile to start it with, by id or name. */
  launchProfile: string | null;
  /** The PiggerCode account to run it on, as `--auth` names it. */
  account: ConnectedServicesLaunchAuthIntent | null;
}>;

export type CliSessionStartFailure = Readonly<{
  kind: 'failed';
  code: string;
  message?: string;
  candidates?: readonly string[];
  details?: unknown;
  host?: string;
  /** The start was sent, and only how it ended is not known. */
  outcomeUnknown: boolean;
}>;

export type CliSessionStartResult =
  | Readonly<{ kind: 'started'; sessionId: string; created: unknown; session: unknown }>
  | Readonly<{ kind: 'approval_requested'; request: ApprovalRequestCreatedResult }>
  | CliSessionStartFailure;

type StartAction = ReturnType<typeof createCliActionExecutorFromCredentials>;

/** A start that is refused before anything is sent, with a code the session commands report. */
export class CliSessionStartRefusedError extends Error {
  readonly code: 'invalid_arguments' | 'unsupported';

  constructor(message: string, code: 'invalid_arguments' | 'unsupported' = 'invalid_arguments') {
    super(message);
    this.name = 'CliSessionStartRefusedError';
    this.code = code;
  }
}

/**
 * Starts a session for a command, typed or scripted: the one way from the command line to the service that opens the
 * agent's terminal. A choice that this terminal would not get is refused here rather than dropped there.
 */
export async function startCliSession(params: Readonly<{
  start: CliSessionStart;
  /** Called only once the choices hold: nobody signs in for a start that is refused anyway. */
  signIn: () => Promise<Credentials>;
  /** Names the attempt, so that the same command sent again finds this start instead of making a second one. */
  attemptId: string;
  /** Only asks how an attempt that was sent before has ended. */
  resumeAttempt?: boolean;
  /** Asks for a secret that the launch profile needs and that is nowhere else; null when nobody can answer. */
  promptSecretFn: SecretPromptFn | null;
}>): Promise<CliSessionStartResult> {
  await refuseChoicesTheTerminalWouldNotGet(params.start);
  const credentials = await params.signIn();
  // A shell can belong to a session, which may be on another computer by now: nothing of it goes into this start.
  const action = createCliActionExecutorFromCredentials({ credentials, processEnv: {} });
  const input = params.resumeAttempt
    ? { agentId: params.start.agentId, ...params.start.input }
    : await completeStartInput({ ...params, credentials, action });

  const result = normalizeActionExecuteResult(await action.execute('session.spawn_new', input, {
    surface: 'cli',
    defaultSessionId: null,
    actionRequestId: params.attemptId,
    ...(params.resumeAttempt ? { resumeActionRequest: true } : {}),
  }));
  if (!result.ok) {
    return {
      kind: 'failed',
      code: result.errorCode,
      ...(result.errorMessage ? { message: result.errorMessage } : {}),
      ...(result.candidates ? { candidates: result.candidates } : {}),
      ...(result.details !== undefined ? { details: result.details } : {}),
      outcomeUnknown: namesASentStart(result.details),
    };
  }
  return isApprovalRequestCreatedResult(result.data)
    ? { kind: 'approval_requested', request: result.data }
    : readStartResult(result.data);
}

async function refuseChoicesTheTerminalWouldNotGet(start: CliSessionStart): Promise<void> {
  const { input } = start;
  const configOptions = mergeSpawnConfigOptionAliases({
    sessionConfigOptionOverrides: input.sessionConfigOptionOverrides,
    configOptions: input.configOptions,
  });
  if (!configOptions.ok) {
    const ids = configOptions.conflicts.map(({ optionId }) => `"${optionId}"`).join(', ');
    throw new CliSessionStartRefusedError(`Two values were given for ${ids}: choose one.`);
  }

  const check = await requireCatalogEntry(start.agentId).getTerminalLaunchOptionCheck();
  const typedPermissionMode = input.permissionMode;
  const reasons = [
    ...check({
      modelId: input.modelId ?? null,
      typedPermissionMode: typedPermissionMode && isPermissionMode(typedPermissionMode) ? typedPermissionMode : null,
      agentModeId: input.agentModeId ?? null,
      configOptionOverrides: configOptions.value,
      launchProfile: start.launchProfile,
    }),
    ...accountReasons(start),
    ...(start.launchProfile && await namesAnotherMachine(input)
      ? ['A launch profile takes its values from this computer, so it cannot start a session on another one.']
      : []),
  ];
  if (reasons.length > 0) throw new CliSessionStartRefusedError(reasons.join(' '));
}

function accountReasons(start: CliSessionStart): string[] {
  const namesAccount = start.account?.kind === 'connected' || start.input.connectedServices !== undefined;
  return namesAccount && !AGENTS_CORE[start.agentId].connectedServices
    ? [`An account cannot be named for ${start.agentId}: it uses the logins added for it in PiggerCode.`]
    : [];
}

async function namesAnotherMachine(input: CliSessionStartInput): Promise<boolean> {
  if (input.machineId) return input.machineId !== (await readSettings()).machineId;
  return input.host !== undefined && input.host !== hostname();
}

/** Fills in what the start does not carry as typed: the launch profile's variables and the account by its id. */
async function completeStartInput(params: Readonly<{
  start: CliSessionStart;
  credentials: Credentials;
  action: StartAction;
  promptSecretFn: SecretPromptFn | null;
}>): Promise<SessionSpawnNewInput> {
  const { start, credentials } = params;
  // Refuses an agent that the account has switched off, and brings the account's action rules into this process.
  const { settings, source } = await bootstrapAccountSettingsContext({
    credentials,
    agentId: start.agentId,
    mode: 'blocking',
  });

  const profile = start.launchProfile
    ? await resolveLaunchProfile({ ...params, query: start.launchProfile, settings, settingsKnown: source !== 'none' })
    : null;
  const environmentVariables = { ...profile?.environmentVariables, ...start.input.environmentVariables };
  const connectedServices = await resolveAccount(params) ?? start.input.connectedServices;
  const permissionMode = start.input.permissionMode ?? profile?.permissionModeSeed;
  const { path } = start.input;
  return {
    agentId: start.agentId,
    ...start.input,
    // The service does not run in this folder: a path from here is told to it in full.
    ...(path && !await namesAnotherMachine(start.input) ? { path: resolve(path) } : {}),
    ...(profile ? { profileId: profile.profileId } : {}),
    ...(Object.keys(environmentVariables).length > 0 ? { environmentVariables } : {}),
    ...(connectedServices ? { connectedServices } : {}),
    ...(permissionMode ? { permissionMode } : {}),
  };
}

async function resolveLaunchProfile(params: Readonly<{
  start: CliSessionStart;
  query: string;
  credentials: Credentials;
  settings: Readonly<Record<string, unknown>>;
  settingsKnown: boolean;
  promptSecretFn: SecretPromptFn | null;
}>): ReturnType<typeof collectProfileStartVariables> {
  if (isActionApprovalRequiredByEnv('session.spawn_new', { surface: 'cli' })) {
    throw new CliSessionStartRefusedError(
      'New sessions from the command line wait for your approval, and the request would show the launch profile\'s '
      + 'secrets. Start this session in the app.',
      'unsupported',
    );
  }
  try {
    const profile = resolveProfileForAgent({
      agentId: params.start.agentId,
      query: params.query,
      customProfiles: readProfilesFromAccountSettings(params.settings).customProfiles,
    });
    return await collectProfileStartVariables({
      agentId: params.start.agentId,
      profile,
      accountSettings: params.settings,
      credentials: params.credentials,
      processEnv: process.env,
      promptSecretFn: params.promptSecretFn,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new CliSessionStartRefusedError(params.settingsKnown
      ? reason
      : `${reason} (The account's settings, with your own launch profiles and saved secrets, could not be read.)`);
  }
}

async function resolveAccount(params: Readonly<{
  start: CliSessionStart;
  action: StartAction;
}>): ReturnType<typeof resolveConnectedServicesLaunchAuthWithInventory> {
  const { agentId, account } = params.start;
  if (!account) return null;
  return await resolveConnectedServicesLaunchAuthWithInventory({
    intent: account,
    supportedServiceIds: AGENTS_CORE[agentId].connectedServices?.supportedServiceIds ?? [],
    listInventory: async () => {
      const inventory = normalizeActionExecuteResult(await params.action.execute(
        'sessions.spawn.connected_services.list',
        { agentId, includeUnavailable: false },
        { surface: 'cli', defaultSessionId: null },
      ));
      if (!inventory.ok) throw new Error(inventory.errorMessage ?? inventory.errorCode);
      return inventory.data ?? null;
    },
  });
}

function namesASentStart(details: unknown): boolean {
  const sent = details && typeof details === 'object' ? details as { accepted?: unknown; spawnNonce?: unknown } : null;
  return sent?.accepted === true && readText(sent.spawnNonce) !== undefined;
}

function readStartResult(data: unknown): CliSessionStartResult {
  const result = data && typeof data === 'object' ? data as Readonly<Record<string, unknown>> : {};
  const sessionId = readText(result.sessionId);
  if (result.type === 'success' && sessionId) {
    return { kind: 'started', sessionId, created: result.created, session: result.session };
  }
  const message = readText(result.errorMessage);
  const host = readText(result.host);
  return {
    kind: 'failed',
    code: readText(result.errorCode) ?? 'session_create_failed',
    ...(message ? { message } : {}),
    ...(host ? { host } : {}),
    outcomeUnknown: false,
  };
}

function readText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}
