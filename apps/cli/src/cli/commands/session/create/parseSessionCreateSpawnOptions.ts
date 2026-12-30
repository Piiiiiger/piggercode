import { AGENT_IDS, type AgentId } from '@piggercode/agents';
import {
  AcpConfigOptionOverridesV1Schema,
  SESSION_PERMISSION_INTENT_INPUTS,
  SessionSpawnTerminalInputSchema,
  parseBackendTargetKey,
  parseSessionPermissionModeAlias,
  type SpawnConfigOptionValue,
} from '@piggercode/protocol';
import { readNonBlankSessionControlIdentifier } from '@/agent/runtime/sessionControlIdentifiers';

import { DEFAULT_CATALOG_AGENT_ID } from '@/backends/types';
import { readFlagValue, hasFlag } from '@/cli/commands/shared/argvFlags';
import { normalizeBackendTargetKeysFromCsv } from '@/cli/commands/session/shared/normalizeBackendTargetKeys';
import { resolveRequestedSessionDirectory } from '@/agent/runtime/resolveRequestedSessionDirectory';
import { parseConnectedServicesBindingsJson, parseConnectedServicesLaunchAuth } from '@/cli/connectedServicesLaunchAuth';
import type { CliSessionStart, CliSessionStartInput } from '@/cli/sessionStart/startCliSession';

export type ParsedSessionCreateSpawnOptions = Readonly<{
  spawnAttemptId: string | null;
  resumeSpawnAttempt: boolean;
  start: CliSessionStart;
}>;

export const SESSION_CREATE_USAGE = [
  'piggercode session create [options]',
  '',
  'Options:',
  '  [--path <path>] [--backend <backend-target>]',
  '  [--title <title>] [--tag <tag>]',
  '  [--prompt <text>|--message <text>]',
  `  [--model <model-id>] [--permission-mode <${SESSION_PERMISSION_INTENT_INPUTS.join('|')}>]`,
  '    Compatible aliases include read-only, workspace_write, safe-yolo, accept-edits, and bypass-permissions.',
  '  [--agent-mode <agent-mode-id>] [--config-option <id=value>]',
  '  [--reasoning-effort <value>] [--ultracode]',
  '  [--config-overrides-json <json>]',
  '  [--env <KEY=VALUE>]',
  '  [--auth <default|cs:<id>>|--connected-services <selector>|--auth-json <json>]',
  '  [--terminal-json <json>]',
  '  [--host <host>] [--machine-id <machineId>]',
  '  [--spawn-attempt-id <id>] [--resume-spawn-attempt]',
  '  [--json]',
].join('\n');

function readRepeatedFlagValues(argv: readonly string[], flag: string): string[] {
  const values: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] !== flag) continue;
    const raw = argv[index + 1];
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (trimmed.length > 0) values.push(trimmed);
  }
  return values;
}

function readRepeatedOpaqueFlagValues(argv: readonly string[], flag: string): string[] {
  const values: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] !== flag) continue;
    const raw = argv[index + 1];
    if (typeof raw === 'string' && raw.trim().length > 0) values.push(raw);
  }
  return values;
}

function readOpaqueFlagValue(argv: readonly string[], flag: string): string | null {
  const index = argv.findIndex((value) => value === flag);
  if (index < 0) return null;
  const raw = argv[index + 1];
  return readNonBlankSessionControlIdentifier(raw);
}

function parseConfigOptionValue(raw: string): SpawnConfigOptionValue {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (raw === 'null') return null;
  if (/^-?\d+(?:\.\d+)?$/.test(raw)) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return raw;
}

function parseConfigOptionFlag(raw: string): Readonly<{ id: string; value: SpawnConfigOptionValue }> {
  const separatorIndex = raw.indexOf('=');
  if (separatorIndex <= 0) {
    throw new Error('Invalid --config-option. Expected <id=value>.');
  }
  const id = raw.slice(0, separatorIndex);
  if (!readNonBlankSessionControlIdentifier(id)) {
    throw new Error('Invalid --config-option. Expected <id=value>.');
  }
  return {
    id,
    value: parseConfigOptionValue(raw.slice(separatorIndex + 1)),
  };
}

function parseJsonFlagValue(raw: string, flag: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`Invalid ${flag}.`);
  }
}

function readParsedJsonFlag<T>(
  argv: readonly string[],
  flag: string,
  parse: (value: unknown) => T,
): T | null {
  const raw = readFlagValue(argv, flag);
  if (!raw) return null;
  const parsed = parseJsonFlagValue(raw, flag);
  try {
    return parse(parsed);
  } catch {
    throw new Error(`Invalid ${flag}.`);
  }
}

function parseEnvironmentVariables(argv: readonly string[]): Record<string, string> | null {
  const values = readRepeatedFlagValues(argv, '--env');
  if (values.length === 0) return null;
  const environmentVariables: Record<string, string> = {};
  for (const raw of values) {
    const separatorIndex = raw.indexOf('=');
    if (separatorIndex <= 0) {
      throw new Error('Invalid --env. Expected <KEY=VALUE>.');
    }
    const key = raw.slice(0, separatorIndex).trim();
    if (!key) {
      throw new Error('Invalid --env. Expected <KEY=VALUE>.');
    }
    environmentVariables[key] = raw.slice(separatorIndex + 1);
  }
  return environmentVariables;
}

/** What follows one of these is a text and no option, however it begins. */
const TEXT_FLAGS = ['--message', '--prompt', '--title', '--tag'];

/** Which of the refused options were given, as `--option value` or as `--option=value`. */
function givenFlags(argv: readonly string[], refused: readonly string[]): string[] {
  const options = argv.filter((_, index) => !TEXT_FLAGS.includes(argv[index - 1] ?? ''));
  return refused.filter((flag) => options.some((arg) => arg === flag || arg.startsWith(`${flag}=`)));
}

/** What a chat session could be told and an agent's own terminal cannot. */
const CHAT_SESSION_FLAGS = [
  '--transcript-storage',
  '--codex-backend-mode',
  '--runtime-descriptor-json',
  '--agent-runtime-descriptor-json',
  '--mcp-selection-json',
] as const;

function refuseChatSessionFlags(argv: readonly string[]): void {
  const given = givenFlags(argv, CHAT_SESSION_FLAGS);
  if (given.length === 0) return;
  throw new Error(
    `Invalid ${given.join(', ')}: a session is the agent's own terminal, which takes no such choice from here. `
    + 'Set it inside the agent.',
  );
}

/** Up to CLI 0.3.89 they named variables stored in the account: a start without those would reach another service. */
function refuseLaunchProfileFlags(argv: readonly string[]): void {
  const given = givenFlags(argv, ['--launch-profile', '--profile']);
  if (given.length === 0) return;
  throw new Error(
    `Invalid ${given.join(', ')}: launch profiles were removed. Pass the variables with --env, `
    + 'or add the service as an account in PiggerCode and name it with --auth.',
  );
}

/** One agent; without a choice the default one. */
function parseAgentId(argv: readonly string[]): AgentId {
  const raw = readFlagValue(argv, '--backend') ?? readFlagValue(argv, '--agent');
  if (!raw) return DEFAULT_CATALOG_AGENT_ID;
  const keys = normalizeBackendTargetKeysFromCsv(raw);
  if (keys.length !== 1) throw new Error(`Usage: ${SESSION_CREATE_USAGE}`);
  const target = parseBackendTargetKey(keys[0]!);
  const agentId = AGENT_IDS.find((id) => id === target.agentId);
  if (!agentId) throw new Error(`Unknown agent "${target.agentId}". PiggerCode runs ${AGENT_IDS.join(', ')}.`);
  return agentId;
}

/** Where in tmux the session's window opens. */
function parseTerminalPlacement(argv: readonly string[]): CliSessionStartInput['terminal'] | null {
  const raw = readFlagValue(argv, '--terminal-json');
  if (!raw) return null;
  const parsed = SessionSpawnTerminalInputSchema.safeParse(parseJsonFlagValue(raw, '--terminal-json'));
  if (!parsed.success) throw new Error('Invalid --terminal-json.');
  const { mode = 'tmux', tmux, herdr } = parsed.data;
  const otherHost = mode !== 'tmux' ? mode : herdr ? 'herdr' : null;
  if (otherHost) throw new Error(`Invalid --terminal-json: sessions run in tmux, not in "${otherHost}".`);
  return { mode, ...(tmux ? { tmux } : {}) };
}

function parseConfigOptions(argv: readonly string[]): Record<string, SpawnConfigOptionValue> | null {
  const configOptions: Record<string, SpawnConfigOptionValue> = {};
  for (const raw of readRepeatedOpaqueFlagValues(argv, '--config-option')) {
    const parsed = parseConfigOptionFlag(raw);
    configOptions[parsed.id] = parsed.value;
  }

  const reasoningEffort = readOpaqueFlagValue(argv, '--reasoning-effort');
  if (reasoningEffort !== null) {
    configOptions.reasoning_effort = reasoningEffort;
  }

  if (hasFlag(argv, '--ultracode')) {
    configOptions.ultracode = true;
  }

  return Object.keys(configOptions).length > 0 ? configOptions : null;
}

export function parseSessionCreateSpawnOptions(argv: readonly string[]): ParsedSessionCreateSpawnOptions {
  refuseChatSessionFlags(argv);
  refuseLaunchProfileFlags(argv);
  const agentId = parseAgentId(argv);
  const path = resolveRequestedSessionDirectory({
    requestedDirectory: readFlagValue(argv, '--path') ?? null,
  });
  const tag = (readFlagValue(argv, '--tag') ?? '').trim();
  const title = (readFlagValue(argv, '--title') ?? '').trim();
  const initialPrompt = (readFlagValue(argv, '--message') ?? readFlagValue(argv, '--prompt') ?? '').trim();
  const modelId = readOpaqueFlagValue(argv, '--model') ?? '';
  const permissionModeRaw = (readFlagValue(argv, '--permission-mode') ?? '').trim();
  const permissionMode = permissionModeRaw ? parseSessionPermissionModeAlias(permissionModeRaw) : null;
  if (permissionModeRaw && !permissionMode) {
    throw new Error(
      `Invalid --permission-mode "${permissionModeRaw}". Expected one of: ${SESSION_PERMISSION_INTENT_INPUTS.join(', ')}.`,
    );
  }
  const agentModeId = readOpaqueFlagValue(argv, '--agent-mode') ?? readOpaqueFlagValue(argv, '--mode') ?? '';
  const host = (readFlagValue(argv, '--host') ?? '').trim();
  const machineId = (readFlagValue(argv, '--machine-id') ?? '').trim();
  const spawnAttemptId = (readFlagValue(argv, '--spawn-attempt-id') ?? '').trim() || null;
  if (spawnAttemptId && (spawnAttemptId.length > 200 || !/^[A-Za-z0-9._:-]+$/.test(spawnAttemptId))) {
    throw new Error('Invalid --spawn-attempt-id.');
  }
  const resumeSpawnAttempt = hasFlag(argv, '--resume-spawn-attempt');
  if (resumeSpawnAttempt && !spawnAttemptId) {
    throw new Error('Invalid --resume-spawn-attempt without --spawn-attempt-id.');
  }
  const sessionConfigOptionOverrides = readParsedJsonFlag(
    argv,
    '--config-overrides-json',
    (value) => AcpConfigOptionOverridesV1Schema.parse(value),
  );
  const configOptions = parseConfigOptions(argv);
  const environmentVariables = parseEnvironmentVariables(argv);
  const authRaw = readFlagValue(argv, '--auth');
  const connectedServicesAliasRaw = readFlagValue(argv, '--connected-services');
  const authJsonRaw = readFlagValue(argv, '--auth-json');
  const connectedServicesJsonRaw = readFlagValue(argv, '--connected-services-json');
  if ((authRaw && connectedServicesAliasRaw) || (authJsonRaw && connectedServicesJsonRaw)) {
    throw new Error('Choose only one connected-services auth option.');
  }
  const connectedServicesAuthRaw = authRaw ?? connectedServicesAliasRaw;
  const connectedServicesRaw = authJsonRaw ?? connectedServicesJsonRaw;
  if (connectedServicesAuthRaw && connectedServicesRaw) {
    throw new Error('Choose only one connected-services auth option.');
  }
  const connectedServices = connectedServicesRaw
    ? parseConnectedServicesBindingsJson(connectedServicesRaw, authJsonRaw ? '--auth-json' : '--connected-services-json')
    : null;
  const terminal = parseTerminalPlacement(argv);

  return {
    spawnAttemptId,
    resumeSpawnAttempt,
    start: {
      agentId,
      account: connectedServicesAuthRaw ? parseConnectedServicesLaunchAuth(connectedServicesAuthRaw) : null,
      input: {
        path,
        ...(title ? { title } : {}),
        ...(tag ? { tag } : {}),
        ...(initialPrompt ? { initialMessage: initialPrompt } : {}),
        ...(modelId ? { modelId } : {}),
        ...(permissionMode ? { permissionMode } : {}),
        ...(agentModeId ? { agentModeId } : {}),
        ...(sessionConfigOptionOverrides ? { sessionConfigOptionOverrides } : {}),
        ...(configOptions ? { configOptions } : {}),
        ...(environmentVariables ? { environmentVariables } : {}),
        ...(connectedServices ? { connectedServices } : {}),
        ...(terminal ? { terminal } : {}),
        ...(host ? { host } : {}),
        ...(machineId ? { machineId } : {}),
      },
    },
  };
}
