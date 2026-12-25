import { parsePermissionModeAlias } from '@piggercode/agents';
import { SESSION_PERMISSION_INTENT_INPUTS } from '@piggercode/protocol';

import { isPermissionMode, type PermissionMode } from '@/api/types';

/** What stands behind `piggercode <agent>`, typed by someone or passed by the service to the runner it starts. */
export type AgentCommandArgs = Readonly<{
  /** The service starts the runner inside a session's terminal; everything else is a start someone typed. */
  startedByService: boolean;
  /** The session this runner belongs to, when the service reopens one. */
  existingSessionId: string | null;
  modelId: string | null;
  permissionMode: PermissionMode | null;
  agentModeId: string | null;
  /** A conversation of the agent's own to reopen. */
  resume: string | null;
  launchProfile: string | null;
  /** The account as `--auth` names it, or as bindings in JSON. */
  account: string | null;
  accountJson: string | null;
  directory: string | null;
  helpRequested: boolean;
  versionRequested: boolean;
  /**
   * Words that mean nothing here. A session is the agent's own terminal, to which no options go from this command, so
   * a typed start refuses them; a runner passes over what another version of the service gave it.
   */
  unknown: readonly string[];
}>;

type Values = { -readonly [Key in keyof AgentCommandArgs]: AgentCommandArgs[Key] } & { unknown: string[] };

const SWITCHES: Readonly<Record<string, (values: Values) => void>> = {
  '--auto': (values) => { values.permissionMode = parsePermissionMode('auto'); },
  '--yolo': (values) => { values.permissionMode = 'yolo'; },
  '--help': (values) => { values.helpRequested = true; },
  '-h': (values) => { values.helpRequested = true; },
  '--version': (values) => { values.versionRequested = true; },
  '-v': (values) => { values.versionRequested = true; },
  '-V': (values) => { values.versionRequested = true; },
  // What every session is; the service still says it, for a runner of an earlier version.
  '--native-terminal': () => {},
};

const OPTIONS: Readonly<Record<string, (values: Values, value: string, flag: string) => void>> = {
  '--model': (values, value) => { values.modelId = value; },
  '--permission-mode': (values, value) => { values.permissionMode = parsePermissionMode(value); },
  '--agent-mode': (values, value) => { values.agentModeId = value; },
  '--resume': (values, value) => { values.resume = value; },
  '-r': (values, value) => { values.resume = value; },
  '--launch-profile': (values, value) => { values.launchProfile = value; },
  '--profile': (values, value) => { values.launchProfile = value; },
  '--auth': setAccount('account'),
  '--connected-services': setAccount('account'),
  '--auth-json': setAccount('accountJson'),
  '--connected-services-json': setAccount('accountJson'),
  '--cd': (values, value) => { values.directory = value; },
  '-C': (values, value) => { values.directory = value; },
  '--started-by': (values, value, flag) => {
    if (value !== 'daemon' && value !== 'terminal') throw new Error(`Invalid ${flag} "${value}".`);
    values.startedByService = value === 'daemon';
  },
  '--existing-session': (values, value) => { values.existingSessionId = value; },
};

export function parseAgentCommandArgs(args: readonly string[]): AgentCommandArgs {
  const values: Values = {
    startedByService: false,
    existingSessionId: null,
    modelId: null,
    permissionMode: null,
    agentModeId: null,
    resume: null,
    launchProfile: null,
    account: null,
    accountJson: null,
    directory: null,
    helpRequested: false,
    versionRequested: false,
    unknown: [],
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    const assigned = arg.startsWith('--') ? arg.indexOf('=') : -1;
    const flag = assigned === -1 ? arg : arg.slice(0, assigned);
    const setOption = Object.hasOwn(OPTIONS, flag) ? OPTIONS[flag] : undefined;
    const setSwitch = Object.hasOwn(SWITCHES, arg) ? SWITCHES[arg] : undefined;
    if (setOption) {
      const next = args[index + 1];
      const value = assigned === -1 ? next?.startsWith('-') ? undefined : next : arg.slice(assigned + 1);
      if (!value?.trim()) throw new Error(missingValueMessage(flag));
      setOption(values, value, flag);
      if (assigned === -1) index += 1;
    } else if (setSwitch) {
      setSwitch(values);
    } else {
      values.unknown.push(arg);
    }
  }
  return values;
}

function setAccount(key: 'account' | 'accountJson') {
  return (values: Values, value: string): void => {
    if (values.account !== null || values.accountJson !== null) {
      throw new Error('Choose one account: --auth (or --connected-services) once, or --auth-json.');
    }
    values[key] = value;
  };
}

function parsePermissionMode(value: string): PermissionMode {
  const mode = parsePermissionModeAlias(value);
  if (mode && isPermissionMode(mode)) return mode;
  throw new Error(`Invalid --permission-mode "${value}". Expected one of: ${SESSION_PERMISSION_INTENT_INPUTS.join(', ')}.`);
}

function missingValueMessage(flag: string): string {
  return flag === '--resume' || flag === '-r'
    ? `Missing value for ${flag}: the id of the conversation. To choose one of your PiggerCode sessions instead, run "piggercode resume".`
    : `Missing value for ${flag}.`;
}
