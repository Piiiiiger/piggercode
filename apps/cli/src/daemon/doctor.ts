/**
 * Daemon doctor utilities
 * 
 * Process discovery and cleanup functions for the daemon
 * Helps diagnose and fix issues with hung or orphaned processes
 */

import spawn from 'cross-spawn';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { readFile, readlink } from 'node:fs/promises';
import { readProcessInstanceFingerprintSync } from '@piggercode/cli-common/processInstance';

import { configuration } from '@/configuration';
import { isProcessRunning } from './processRunState';
import { listProcessSnapshot } from './processSnapshotCache';
import { posixPsEnvironment } from './posixPs';
import { waitForTrackedRunnerProcessesExit } from './sessions/waitForTrackedRunnerProcessesExit';

const SAFE_RESPAWN_ENVIRONMENT_VARIABLE_KEYS = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'CODEX_SQLITE_HOME'] as const;
const DAEMON_OWNERSHIP_ENVIRONMENT_VARIABLE_KEYS = [
  'PIGGERCODE_HOME_DIR',
  'PIGGERCODE_ACTIVE_SERVER_ID',
  'PIGGERCODE_DAEMON_LIFECYCLE_SCOPE_ID',
  'PIGGERCODE_SERVER_URL',
  'PIGGERCODE_WEBAPP_URL',
  'PIGGERCODE_PUBLIC_SERVER_URL',
] as const;
const WINDOWS_HAPPY_HOST_PROCESS_NAMES = new Set(['piggercode', 'piggercode.exe', 'node', 'node.exe', 'bun', 'bun.exe', 'mainthread']);

export type DaemonOwnershipEnvironmentVariables = Partial<Record<
  typeof DAEMON_OWNERSHIP_ENVIRONMENT_VARIABLE_KEYS[number],
  string
>>;

export type HappyProcessInfo = {
  pid: number;
  command: string;
  type: string;
  /** Its command line looks like PiggerCode, but nothing on this computer shows that it is. */
  ownerUnknown?: true;
  cwd?: string;
  environmentVariables?: Record<string, string>;
  daemonOwnershipEnvironmentVariables?: DaemonOwnershipEnvironmentVariables;
};

export type ProcessInfoByPid = {
  pid: number;
  stat?: string;
  name?: string;
  cmd?: string;
  cwd?: string;
  environmentVariables?: Record<string, string>;
  daemonOwnershipEnvironmentVariables?: DaemonOwnershipEnvironmentVariables;
};

type RawProcessInfo = ProcessInfoByPid;

function parseEnvironmentEntries(entries: readonly string[]): Array<readonly [string, string]> {
  return entries.flatMap((entry) => {
    const index = entry.indexOf('=');
    if (index <= 0) return [];
    return [[entry.slice(0, index), entry.slice(index + 1)] as const];
  });
}

function pickEnvironmentVariables<Key extends string>(
  pairs: readonly (readonly [string, string])[],
  keys: readonly Key[],
): Partial<Record<Key, string>> | undefined {
  const keySet = new Set<string>(keys);
  const picked: Partial<Record<Key, string>> = {};
  for (const [key, value] of pairs) {
    if (!keySet.has(key)) continue;
    const trimmed = value.trim();
    if (trimmed) {
      picked[key as Key] = trimmed;
    }
  }
  return Object.keys(picked).length > 0 ? picked : undefined;
}

async function readProcessEnvironmentPairsFromProcfs(pid: number): Promise<Array<readonly [string, string]> | null> {
  if (process.platform !== 'linux') return null;
  try {
    const raw = await readFile(`/proc/${pid}/environ`);
    if (!raw || raw.length === 0) return null;
    return parseEnvironmentEntries(raw.toString('utf8').split('\u0000').filter(Boolean));
  } catch {
    return null;
  }
}

async function readDaemonOwnershipEnvironmentVariablesFromProcfs(
  pid: number,
): Promise<DaemonOwnershipEnvironmentVariables | undefined> {
  const pairs = await readProcessEnvironmentPairsFromProcfs(pid);
  return pairs
    ? pickEnvironmentVariables(pairs, DAEMON_OWNERSHIP_ENVIRONMENT_VARIABLE_KEYS)
    : undefined;
}

function readDaemonOwnershipEnvironmentVariablesFromPosixPs(
  pid: number,
): DaemonOwnershipEnvironmentVariables | undefined {
  if (process.platform === 'linux' || process.platform === 'win32') return undefined;
  try {
    const raw = execFileSync('ps', ['eww', '-p', String(pid), '-o', 'command='], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: posixPsEnvironment(),
    });
    const pairs = parseEnvironmentEntries(raw.split(/\s+/u).filter(Boolean));
    return pickEnvironmentVariables(pairs, DAEMON_OWNERSHIP_ENVIRONMENT_VARIABLE_KEYS);
  } catch {
    return undefined;
  }
}

async function readDaemonOwnershipEnvironmentVariablesByPid(
  pid: number,
): Promise<DaemonOwnershipEnvironmentVariables | undefined> {
  return await readDaemonOwnershipEnvironmentVariablesFromProcfs(pid)
    ?? readDaemonOwnershipEnvironmentVariablesFromPosixPs(pid);
}

async function getProcessInfoByPidProcfs(
  pid: number,
): Promise<RawProcessInfo | null> {
  // Prefer /proc on Linux: it's faster and avoids races/parsing issues from repeated `ps` calls.
  if (process.platform !== 'linux') return null;
  try {
    const raw = await readFile(`/proc/${pid}/cmdline`);
    if (!raw || raw.length === 0) return null;
    const parts = raw
      .toString('utf8')
      .split('\u0000')
      .filter(Boolean);
    if (parts.length === 0) return null;
    const cmd = parts.join(' ');
    const name = path.basename(parts[0] ?? '');
    const cwd = await readlink(`/proc/${pid}/cwd`).catch(() => undefined);
    const environmentPairs = await readProcessEnvironmentPairsFromProcfs(pid);
    const environmentVariables = environmentPairs
      ? pickEnvironmentVariables(environmentPairs, SAFE_RESPAWN_ENVIRONMENT_VARIABLE_KEYS)
      : undefined;
    const daemonOwnershipEnvironmentVariables = environmentPairs
      ? pickEnvironmentVariables(environmentPairs, DAEMON_OWNERSHIP_ENVIRONMENT_VARIABLE_KEYS)
      : undefined;
    return { pid, name, cmd, cwd, environmentVariables, daemonOwnershipEnvironmentVariables };
  } catch {
    return null;
  }
}

function normalizeProcessName(name: string | undefined): string {
  const normalized = String(name ?? '').trim().replaceAll('\\', '/').toLowerCase();
  return normalized.split('/').pop() ?? normalized;
}

export function isWindowsHappyHostProcessCandidate(name: string | undefined): boolean {
  return WINDOWS_HAPPY_HOST_PROCESS_NAMES.has(normalizeProcessName(name));
}

function parsePositiveInt(value: unknown): number | null {
  const parsed = typeof value === 'number'
    ? value
    : Number.parseInt(typeof value === 'string' ? value : '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function parseWindowsProcessInfoOutput(output: string): Map<number, { pid: number; name?: string; cmd?: string }> {
  const trimmed = output.trim();
  if (!trimmed) return new Map();

  const parsed = JSON.parse(trimmed) as unknown;
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  const result = new Map<number, { pid: number; name?: string; cmd?: string }>();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const pid = parsePositiveInt((row as { ProcessId?: unknown }).ProcessId);
    if (!pid) continue;
    const name = typeof (row as { Name?: unknown }).Name === 'string' ? (row as { Name?: string }).Name : undefined;
    const commandLine = typeof (row as { CommandLine?: unknown }).CommandLine === 'string'
      ? (row as { CommandLine?: string }).CommandLine?.trim()
      : undefined;
    result.set(pid, { pid, ...(name ? { name } : {}), ...(commandLine ? { cmd: commandLine } : {}) });
  }
  return result;
}

async function getProcessInfosByPidWindows(
  pids: readonly number[],
): Promise<Map<number, { pid: number; name?: string; cmd?: string }>> {
  if (process.platform !== 'win32') return new Map();

  const uniquePids = Array.from(new Set(pids.filter((pid) => Number.isInteger(pid) && pid > 0)));
  if (uniquePids.length === 0) return new Map();

  try {
    const filter = uniquePids.map((pid) => `ProcessId=${pid}`).join(' OR ');
    const script = [
      `$rows = Get-CimInstance Win32_Process -Filter "${filter}" | Select-Object ProcessId, Name, CommandLine`,
      'if ($null -eq $rows) { return }',
      '$rows | ConvertTo-Json -Compress',
    ].join('; ');
    const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    return parseWindowsProcessInfoOutput(output);
  } catch {
    return new Map();
  }
}

/** Empty when Windows does not list anything. */
export async function getAllProcessInfosWindows(): Promise<Map<number, { pid: number; name?: string; cmd?: string }>> {
  if (process.platform !== 'win32') return new Map();

  try {
    const script = [
      '$rows = Get-CimInstance Win32_Process | Select-Object ProcessId, Name, CommandLine',
      'if ($null -eq $rows) { return }',
      '$rows | ConvertTo-Json -Compress',
    ].join('; ');
    const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    return parseWindowsProcessInfoOutput(output);
  } catch {
    return new Map();
  }
}

async function getProcessInfoByPidWindows(pid: number): Promise<{ pid: number; name?: string; cmd?: string } | null> {
  return (await getProcessInfosByPidWindows([pid])).get(pid) ?? null;
}

function getProcessInfoByPidPosix(pid: number): RawProcessInfo | null {
  if (process.platform === 'linux' || process.platform === 'win32') return null;

  try {
    const output = execFileSync('ps', ['-o', 'stat=,ucomm=,command=', '-p', String(pid)], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: posixPsEnvironment(),
    }).trim();
    const line = output
      .split('\n')
      .map((entry) => entry.trim())
      .find((entry) => entry.length > 0);
    if (!line) return null;

    const match = /^(\S+)\s+(\S+)\s+(.*)$/.exec(line) ?? /^(\S+)\s+(\S+)$/.exec(line);
    if (!match) return null;

    const stat = match[1]?.trim() ?? '';
    const name = match[2]?.trim() ?? '';
    const cmd = match[3]?.trim() || name;

    if (!stat || (!name && !cmd)) return null;
    const daemonOwnershipEnvironmentVariables = readDaemonOwnershipEnvironmentVariablesFromPosixPs(pid);
    return {
      pid,
      stat,
      ...(name ? { name } : {}),
      ...(cmd ? { cmd } : {}),
      ...(daemonOwnershipEnvironmentVariables
        ? { daemonOwnershipEnvironmentVariables }
        : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Canonical cross-platform PID inspection for callers that need the live executable/command line.
 * Platform-specific retrieval stays here so lifecycle and provider code do not grow competing
 * `ps`/procfs/CIM readers with divergent failure behavior.
 */
export async function readProcessInfoByPid(pid: number): Promise<ProcessInfoByPid | null> {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  return await getProcessInfoByPidProcfs(pid)
    ?? getProcessInfoByPidPosix(pid)
    ?? await getProcessInfoByPidWindows(pid);
}

function holdsPiggerCode(folder: string): boolean {
  try {
    const isProgram = (name: string) => statSync(path.join(folder, name), { throwIfNoEntry: false })?.isFile() === true;
    if (isProgram('piggercode') || isProgram('piggercode.exe')) return true;
    const manifest = JSON.parse(readFileSync(path.join(folder, 'package.json'), 'utf8')) as Readonly<{ name?: unknown }> | null;
    return manifest?.name === '@piggercode/cli';
  } catch {
    return false;
  }
}

/** What runs JavaScript, by its process name. Some systems cut a long name or give the one of the main thread. */
const JAVASCRIPT_HOST = /^(?:node|bun|happier-js-run\w*|(?:node-)?mainthread)(?:\.exe)?$/u;

/**
 * The way PiggerCode starts its programs: a JavaScript host, long options, then the file it executes. The words come
 * joined by blanks and a path can hold some too, so everything between the options and the name of the entry is the path.
 */
const EXECUTED_ENTRY = new RegExp([
  /^"?(?:[^"]*?\/)?(?:node|bun|happier-js-runtime)(?:\.exe)?"?/u,
  /(?:\s+--(?:(?:import|require)\s+\S+|[\w-]+(?:=\S+)?))*/u,
  /\s+"?(?!-)(.*?(?:dist\/index\.mjs|src\/index\.ts|bin\/piggercode\.mjs))(?=["\s]|$)/u,
].map((part) => part.source).join(''), 'iu');

/** An installed version can be gone while a session still runs it; the name of its folder says enough. */
const ENTRY_OF_INSTALLED_VERSION = /^(?:(?!\s(?:[a-z]:)?\/).)+\/\.piggercode\/cli[^/]*\/versions\/[^/]+\/package-dist\/index\.mjs$/iu;

/**
 * Whose program a process executes. Many projects have a `dist/index.mjs`, and the one this fork comes from has the very
 * same layout, so the folder around the file has to say it. Merely naming PiggerCode's file, as an editor does, says
 * nothing.
 */
function readProgramOwner(
  processName: string,
  command: string,
  cwd: string | undefined,
): 'piggercode' | 'another' | 'unknown' {
  const entry = JAVASCRIPT_HOST.test(processName) ? EXECUTED_ENTRY.exec(command)?.[1] : undefined;
  if (!entry || !(path.isAbsolute(entry) || cwd)) return 'unknown';
  const file = path.resolve(cwd ?? '', entry);
  if (existsSync(file)) return holdsPiggerCode(path.dirname(path.dirname(file))) ? 'piggercode' : 'another';
  return path.isAbsolute(entry) && ENTRY_OF_INSTALLED_VERSION.test(entry) ? 'piggercode' : 'unknown';
}

/**
 * Find all Happier CLI processes (including current process)
 */
export function classifyHappyProcess(proc: RawProcessInfo): HappyProcessInfo | null {
  const cmd = proc.cmd || '';
  const name = proc.name || '';
  const normalizedCommand = cmd.replaceAll('\\', '/');
  const normalizedName = normalizeProcessName(name);
  const isNodeHostProcess = normalizedName === 'node' || normalizedName === 'node.exe' || normalizedName === 'mainthread';
  const isCliSourceSnapshotCommand =
    normalizedCommand.includes('/cli-dist-snapshot/src/index.ts') ||
    normalizedCommand.includes('/cli-dist/src/index.ts') ||
    (
      (normalizedCommand.includes('/.project/logs/e2e/') || normalizedCommand.includes('/.project/tmp/')) &&
      /\/cli-[^/\s]+\/src\/index\.ts(?:\s|$)/.test(normalizedCommand)
    );

  const isPackagedProgram = normalizedName === 'piggercode' || normalizedName === 'piggercode.exe';

  // NOTE: Be intentionally strict here. This classification is used for PID reuse safety
  // (reattach + stopSession). A false positive could cause us to adopt/kill a non-Happy process.
  const isHappy =
    (isNodeHostProcess &&
      (normalizedCommand.includes('@piggercode/cli') ||
        normalizedCommand.includes('dist/index.mjs') ||
        normalizedCommand.includes('package-dist/index.mjs') ||
        normalizedCommand.includes('bin/piggercode.mjs') ||
        // Some runtime handoff paths execute snapshot `src/index.ts` directly under `node`
        // (without the tsx import hook), so keep this as a first-class Happy process shape.
        isCliSourceSnapshotCommand ||
        (normalizedCommand.includes('tsx') &&
          normalizedCommand.includes('src/index.ts') &&
          (normalizedCommand.includes('apps/cli') ||
            normalizedCommand.includes('@piggercode/cli') ||
            isCliSourceSnapshotCommand)))) ||
    normalizedCommand.includes('piggercode.mjs') ||
    normalizedCommand.includes('@piggercode/cli') ||
    normalizedCommand.includes('package-dist/index.mjs') ||
    isPackagedProgram;

  if (!isHappy) return null;
  const owner = isPackagedProgram ? 'piggercode' : readProgramOwner(normalizedName, normalizedCommand, proc.cwd);
  if (owner === 'another') return null;

  // Classify process type
  let type = 'unknown';
  if (proc.pid === process.pid) {
    type = 'current';
  } else if (cmd.includes('--version')) {
    type = cmd.includes('tsx') ? 'dev-daemon-version-check' : 'daemon-version-check';
  } else if (cmd.includes('daemon start-sync') || cmd.includes('daemon start')) {
    type = cmd.includes('tsx') ? 'dev-daemon' : 'daemon';
  } else if (cmd.includes('--started-by daemon')) {
    type = cmd.includes('tsx') ? 'dev-daemon-spawned' : 'daemon-spawned-session';
  } else if (cmd.includes('doctor')) {
    type = cmd.includes('tsx') ? 'dev-doctor' : 'doctor';
  } else {
    type = cmd.includes('tsx') ? 'dev-session' : 'user-session';
  }

  return {
    pid: proc.pid,
    command: cmd || name,
    type,
    ...(owner === 'unknown' ? { ownerUnknown: true } : {}),
    ...(proc.daemonOwnershipEnvironmentVariables
      ? { daemonOwnershipEnvironmentVariables: proc.daemonOwnershipEnvironmentVariables }
      : {}),
  };
}

async function findAllHappyProcessesSnapshot(): Promise<HappyProcessInfo[]> {
  try {
    const processes = await listProcessSnapshot().catch((error: unknown) => {
      if (process.platform !== 'win32') throw error;
      return [];
    });
    const windowsProcessInfoByPid = await getProcessInfosByPidWindows(
      processes.filter((proc) => isWindowsHappyHostProcessCandidate(proc.name)).map((proc) => proc.pid),
    );
    const allProcesses: HappyProcessInfo[] = [];
    
    for (const proc of processes) {
      const procfsInfo = process.platform === 'linux' ? await getProcessInfoByPidProcfs(proc.pid) : null;
      const classified = classifyHappyProcess(procfsInfo ?? windowsProcessInfoByPid.get(proc.pid) ?? proc);
      if (!classified) continue;
      if (procfsInfo?.cwd) classified.cwd = procfsInfo.cwd;
      if (procfsInfo?.environmentVariables) classified.environmentVariables = procfsInfo.environmentVariables;
      if (!classified.daemonOwnershipEnvironmentVariables) {
        const daemonOwnershipEnvironmentVariables = await readDaemonOwnershipEnvironmentVariablesByPid(classified.pid);
        if (daemonOwnershipEnvironmentVariables) {
          classified.daemonOwnershipEnvironmentVariables = daemonOwnershipEnvironmentVariables;
        }
      }
      allProcesses.push(classified);
    }

    if (process.platform === 'win32' && allProcesses.length === 0) {
      for (const proc of (await getAllProcessInfosWindows()).values()) {
        const classified = classifyHappyProcess(proc);
        if (!classified) continue;
        allProcesses.push(classified);
      }
    }

    return allProcesses;
  } catch (error) {
    return [];
  }
}

let findAllHappyProcessesInFlight: Promise<HappyProcessInfo[]> | null = null;

export async function findAllHappyProcesses(): Promise<HappyProcessInfo[]> {
  if (findAllHappyProcessesInFlight) {
    return await findAllHappyProcessesInFlight;
  }
  const snapshot = findAllHappyProcessesSnapshot();
  findAllHappyProcessesInFlight = snapshot;
  try {
    return await snapshot;
  } finally {
    if (findAllHappyProcessesInFlight === snapshot) {
      findAllHappyProcessesInFlight = null;
    }
  }
}

export async function findHappyProcessByPid(pid: number): Promise<HappyProcessInfo | null> {
  const classified = await classifyProcessByPid(pid);
  if (classified.kind === 'happy') return classified.process;
  return null;
}

export type ProcessByPidClassification =
  | Readonly<{ kind: 'happy'; process: HappyProcessInfo }>
  | Readonly<{ kind: 'not_happy' }>
  | Readonly<{ kind: 'unknown' }>;

export type DaemonLifecycleProcessByPidClassification =
  | Readonly<{ kind: 'daemon'; process: HappyProcessInfo }>
  | Readonly<{ kind: 'not_daemon' }>
  | Readonly<{ kind: 'unknown' }>;

function classifyRawProcessByPid(proc: RawProcessInfo): ProcessByPidClassification {
  const happy = classifyHappyProcess(proc);
  return happy ? { kind: 'happy', process: happy } : { kind: 'not_happy' };
}

export async function classifyProcessByPid(pid: number): Promise<ProcessByPidClassification> {
  const processInfo = await readProcessInfoByPid(pid);
  if (processInfo) {
    return classifyRawProcessByPid(processInfo);
  }
  const all = await findAllHappyProcesses();
  const happy = all.find((p) => p.pid === pid);
  return happy ? { kind: 'happy', process: happy } : { kind: 'unknown' };
}

/**
 * Classify whether a PID can own the daemon lifecycle without collapsing a verified unrelated
 * process into the same result as an unreadable process. Lifecycle callers may reclaim the former
 * but must keep the latter fail-closed unless an authenticated control probe proves ownership.
 */
export async function classifyDaemonLifecycleProcessByPid(
  pid: number,
): Promise<DaemonLifecycleProcessByPidClassification> {
  const classified = await classifyProcessByPid(pid);
  if (classified.kind === 'unknown') return classified;
  if (classified.kind === 'not_happy') return { kind: 'not_daemon' };
  return classified.process.type === 'daemon' || classified.process.type === 'dev-daemon'
    ? { kind: 'daemon', process: classified.process }
    : { kind: 'not_daemon' };
}

const SERVICE_AND_SESSION_PROCESS_TYPES: ReadonlySet<string> = new Set([
  'daemon',
  'dev-daemon',
  'daemon-spawned-session',
  'dev-daemon-spawned',
  'daemon-version-check',
  'dev-daemon-version-check',
]);

/** A process as it was shown to whoever decides, with what proves that the pid still belongs to it. */
export type ListedProcess = Readonly<{ pid: number; command: string; fingerprint: string | null }>;

/** The background service on this computer and every session it started. */
export async function findServiceAndSessionProcesses(): Promise<ListedProcess[]> {
  const listed: ListedProcess[] = [];
  for (const { pid, type } of await findAllHappyProcesses()) {
    if (!SERVICE_AND_SESSION_PROCESS_TYPES.has(type)) continue;
    // Read again between two equal fingerprints, so that the command shown is the one of this very process.
    const fingerprint = readProcessInstanceFingerprintSync(pid);
    const current = await findHappyProcessByPid(pid);
    if (fingerprint !== readProcessInstanceFingerprintSync(pid)) continue;
    // Only its command line led here, no record of PiggerCode's, so it has to be certain whose it is.
    if (!current || current.ownerUnknown || !SERVICE_AND_SESSION_PROCESS_TYPES.has(current.type)) continue;
    listed.push({ pid, command: current.command, fingerprint });
  }
  return listed;
}

export type EndProcessesResult = Readonly<{
  ended: readonly ListedProcess[];
  left: readonly Readonly<{ process: ListedProcess; reason: string }>[];
}>;

/**
 * Ends the listed processes. A session first closes its agent and tells the relay that it has ended, so each gets the
 * time that stopping a session allows; only what still runs then is killed. A signal goes to a pid only while the
 * listed process has it.
 */
export async function endProcesses(
  processes: readonly ListedProcess[],
  wait: Readonly<{ timeoutMs: number; pollIntervalMs: number }> = {
    timeoutMs: configuration.daemonStopSessionWaitForExitMs,
    pollIntervalMs: configuration.daemonStopSessionWaitForExitPollIntervalMs,
  },
): Promise<EndProcessesResult> {
  const reasons = new Map<ListedProcess, string>();
  /** The ones that got the signal and may still be running. */
  const signal = async (listed: readonly ListedProcess[], name: 'SIGTERM' | 'SIGKILL'): Promise<ListedProcess[]> => {
    const signalled: ListedProcess[] = [];
    for (const process of listed) {
      const state = await readListedProcessState(process);
      if (state === 'ended') continue;
      try {
        if (state === 'unknown') throw new Error('could not verify that it is still the same process');
        sendEndSignal(process.pid, name);
        signalled.push(process);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') continue;
        reasons.set(process, error instanceof Error ? error.message : String(error));
      }
    }
    if (signalled.length > 0) await waitForTrackedRunnerProcessesExit({ runners: signalled, ...wait });
    return signalled;
  };

  const killed = await signal(await signal(processes, 'SIGTERM'), 'SIGKILL');
  for (const process of killed) {
    if (await readListedProcessState(process) !== 'ended') reasons.set(process, 'it did not end');
  }
  return {
    ended: processes.filter((process) => !reasons.has(process)),
    left: [...reasons].map(([process, reason]) => ({ process, reason })),
  };
}

async function readListedProcessState(process: ListedProcess): Promise<'running' | 'ended' | 'unknown'> {
  if (!(await isProcessRunning(process.pid))) return 'ended';
  const fingerprint = readProcessInstanceFingerprintSync(process.pid);
  if (!fingerprint || !process.fingerprint) return 'unknown';
  // The pid of a program that has ended goes to another one sooner or later.
  return fingerprint === process.fingerprint ? 'running' : 'ended';
}

function sendEndSignal(pid: number, name: 'SIGTERM' | 'SIGKILL'): void {
  if (process.platform !== 'win32') {
    process.kill(pid, name);
    return;
  }
  const result = spawn.sync('taskkill', ['/F', '/PID', String(pid)], { stdio: 'pipe' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`taskkill exited with code ${result.status}`);
}
