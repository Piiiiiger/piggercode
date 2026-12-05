import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expandHomeDirPath, resolveHomeDirFromEnvironment } from '@piggercode/cli-common/expandHomeDirPath';

import { readClaudeTranscriptActivity } from './claudeActivity';

type ClaudeTranscriptActivity = ReturnType<typeof readClaudeTranscriptActivity>;
import { refreshClaudeQuotaCacheFile, resolveClaudeQuotaNonBlocking } from './claudeQuota';
import { readClaudeTranscriptCacheState } from './claudeTranscriptCache';
import { runCodexStatuslineMcpStdioServer } from './codexMcpServer';
import { type GitSummary, isSharedOrNetworkMount, readGitSummary } from './gitInfo';
import {
  type AgyStatusPayload,
  type ClaudeStatusPayload,
  claudePayloadLacksUsage,
  renderAgyPanel,
  renderClaudePanel,
} from './renderPanel';
import {
  defaultStatuslineCacheDir,
  resolveDefaultProviderSpendRoots,
  scanProviderSpend,
  spendSinceTimestamp,
} from './transcriptSpend';

const FIVE_HOURS_MS = 5 * 3_600_000;
const SEVEN_DAYS_MS = 7 * 24 * 3_600_000;
const PANEL_SNAPSHOT_VERSION = 1;
const SNAPSHOT_COMPLETE_TTL_MS = 4_000;
const SNAPSHOT_PARTIAL_TTL_MS = 1_000;
const SNAPSHOT_LOCK_TTL_MS = 15_000;
const BACKGROUND_SCAN_BUDGET_MS = 1_500;
const MAX_CACHED_CWDS = 16;
const MAX_CACHED_TRANSCRIPTS = 16;

type PersistedPanelSnapshot = {
  version: number;
  updatedAtMs: number;
  complete: boolean;
  fiveHourUsd: number;
  sevenDayUsd: number;
  monthUsd: number;
  allUsd: number;
  recentMinutesUsd: Record<string, number>;
  sessionUsdByConversation: Record<string, number>;
  gitByCwd: Record<string, { summary: GitSummary | null; updatedAtMs: number }>;
  claudeActivityByTranscript?: Record<string, { activity: ClaudeTranscriptActivity; updatedAtMs: number }>;
};

type SnapshotRefreshPayload = {
  provider: 'claude' | 'agy';
  cwd: string | null;
  conversationId: string | null;
  transcriptPath: string | null;
  fiveHourStart: number | null;
  sevenDayStart: number | null;
  lockToken?: string;
  cacheDir?: string;
  roots?: readonly string[];
};

export type CliStatuslineEntrypointDeps = Readonly<{
  stdinText?: string;
  cacheDir?: string;
  roots?: readonly string[];
  writeStdout?: (text: string) => void;
  spawnBackground?: (args: string[]) => void;
  gitSkipSubprocess?: boolean;
  now?: Date;
}>;

function readPositiveInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.trunc(value);
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number.parseInt(value.trim(), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function readTerminalColumns(hintColumns?: unknown): number {
  const fromHint = readPositiveInt(hintColumns);
  if (fromHint) return fromHint;
  const fromStdout = readPositiveInt(process.stdout.columns);
  if (fromStdout) return fromStdout;
  const fromEnv = readPositiveInt(process.env.COLUMNS);
  if (fromEnv) return fromEnv;
  return 100;
}

async function readStdinText(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function resolveConnectedClaudeAccountLabel(env: NodeJS.ProcessEnv): string | null {
  const raw = env.PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_V1?.trim();
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item === 'object' && typeof (item as { profileId?: unknown }).profileId === 'string') {
            return (item as { profileId: string }).profileId;
          }
        }
      }
    } catch {
      // Ignore malformed env marker.
    }
  }
  const rawCfg = (env.PIGGERCODE_STATUSLINE_RAW_CLAUDE_CONFIG_DIR ?? env.CLAUDE_CONFIG_DIR)?.trim();
  const cfg = rawCfg ? expandHomeDirPath(rawCfg, env) : '';
  const defaultClaudeDir = join(resolveHomeDirFromEnvironment(env), '.claude');
  if (cfg && cfg !== defaultClaudeDir && cfg !== join(homedir(), '.claude')) {
    return cfg.split('/').filter(Boolean).at(-2) ?? null;
  }
  return null;
}

export function relocateStatuslineProcessCwd(
  argv: readonly string[] = [],
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const outArgv = [...argv];
  if (platform === 'win32') {
    return outArgv;
  }
  let initialCwd = '';
  try {
    initialCwd = process.cwd();
  } catch {
    initialCwd = '';
  }
  const mode = (outArgv[0] ?? '').trim();
  if (mode === '__refresh-claude-quota' && typeof outArgv[1] === 'string') {
    const expandedArg = expandHomeDirPath(outArgv[1].trim(), env, platform);
    if (expandedArg) {
      outArgv[1] = !isAbsolute(expandedArg) && initialCwd ? resolve(initialCwd, expandedArg) : expandedArg;
    }
  }
  if (env.CLAUDE_CONFIG_DIR !== undefined && env.PIGGERCODE_STATUSLINE_RAW_CLAUDE_CONFIG_DIR === undefined) {
    env.PIGGERCODE_STATUSLINE_RAW_CLAUDE_CONFIG_DIR = env.CLAUDE_CONFIG_DIR;
  }
  for (const key of ['PIGGERCODE_HOME_DIR', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'XDG_CACHE_HOME'] as const) {
    const rawVal = env[key];
    const trimmedVal = typeof rawVal === 'string' ? rawVal.trim() : '';
    if (trimmedVal) {
      const expandedVal = expandHomeDirPath(trimmedVal, env, platform);
      if (!isAbsolute(expandedVal) && initialCwd) {
        env[key] = resolve(initialCwd, expandedVal);
      } else if (expandedVal !== rawVal) {
        env[key] = expandedVal;
      }
    }
  }
  try {
    process.chdir('/');
  } catch {
    // Best-effort working directory release.
  }
  return outArgv;
}

function windowStartFromResetIso(resetsAt: string | null | undefined, lengthMs: number, nowMs: number): number | null {
  if (!resetsAt) return null;
  const parsed = Date.parse(resetsAt);
  if (!Number.isFinite(parsed)) return null;
  return parsed <= nowMs ? parsed : parsed - lengthMs;
}

function panelSnapshotPaths(cacheDir: string, provider: 'claude' | 'agy', roots: readonly string[]): Readonly<{
  snapshotPath: string;
  lockPath: string;
}> {
  const hash = createHash('sha256').update(roots.join('\0')).digest('hex').slice(0, 12);
  const snapshotPath = join(cacheDir, `panel-snapshot-${provider}-${hash}.json`);
  return { snapshotPath, lockPath: `${snapshotPath}.lock` };
}

function readPanelSnapshot(snapshotPath: string): PersistedPanelSnapshot | null {
  try {
    const parsed = JSON.parse(readFileSync(snapshotPath, 'utf8')) as PersistedPanelSnapshot;
    if (
      parsed
      && parsed.version === PANEL_SNAPSHOT_VERSION
      && typeof parsed.updatedAtMs === 'number'
      && parsed.recentMinutesUsd
      && typeof parsed.recentMinutesUsd === 'object'
      && parsed.sessionUsdByConversation
      && typeof parsed.sessionUsdByConversation === 'object'
      && parsed.gitByCwd
      && typeof parsed.gitByCwd === 'object'
    ) {
      return parsed;
    }
  } catch {
    // Rebuild cleanly when absent or corrupt.
  }
  return null;
}

function writePanelSnapshotAtomic(snapshotPath: string, snapshot: PersistedPanelSnapshot): void {
  const tmp = `${snapshotPath}.${process.pid}.tmp`;
  try {
    mkdirSync(join(snapshotPath, '..'), { recursive: true });
    writeFileSync(tmp, JSON.stringify(snapshot), 'utf8');
    renameSync(tmp, snapshotPath);
  } catch {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // Ignore cleanup failure.
    }
  }
}

function ownsSnapshotLock(lockPath: string, lockToken: string | undefined): boolean {
  if (!lockToken) return true;
  try {
    return readFileSync(lockPath, 'utf8').trim() === lockToken;
  } catch {
    return false;
  }
}

function releaseSnapshotLockIfOwned(lockPath: string, lockToken: string | undefined): void {
  if (!ownsSnapshotLock(lockPath, lockToken)) return;
  try {
    rmSync(lockPath, { force: true });
  } catch {
    // Ignore cleanup failure.
  }
}

function tryAcquireSnapshotLock(lockPath: string, cacheDir: string, nowMs: number): string | null {
  try {
    mkdirSync(cacheDir, { recursive: true });
  } catch {
    return null;
  }

  const lockToken = randomUUID();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(lockPath, 'wx', 0o600);
      try {
        writeFileSync(fd, `${lockToken}\n`, 'utf8');
      } finally {
        closeSync(fd);
      }
      return lockToken;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') return null;
      try {
        const st = statSync(lockPath);
        if (nowMs - st.mtimeMs < SNAPSHOT_LOCK_TTL_MS) return null;
        // Replace expired lock atomically via rename when still unchanged, avoiding double-unlink races.
        const reclaimTmp = `${lockPath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
        writeFileSync(reclaimTmp, `${lockToken}\n`, { encoding: 'utf8', mode: 0o600 });
        if (statSync(lockPath).mtimeMs === st.mtimeMs) {
          renameSync(reclaimTmp, lockPath);
          return lockToken;
        }
        rmSync(reclaimTmp, { force: true });
        return null;
      } catch {
        // Lock was just removed concurrently; retry wx once.
      }
    }
  }
  return null;
}

function encodeRefreshArg(payload: SnapshotRefreshPayload): string {
  return `b64:${Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')}`;
}

function decodeRefreshArg(arg: string | undefined): SnapshotRefreshPayload | null {
  if (!arg) return null;
  try {
    const json = arg.startsWith('b64:')
      ? Buffer.from(arg.slice(4), 'base64url').toString('utf8')
      : arg;
    const parsed = JSON.parse(json) as SnapshotRefreshPayload;
    if (parsed && (parsed.provider === 'claude' || parsed.provider === 'agy')) {
      return parsed;
    }
  } catch {
    // Ignore malformed worker argument.
  }
  return null;
}

function pruneBoundedMap<T extends { updatedAtMs: number }>(
  map: Record<string, T>,
  maxEntries: number,
): Record<string, T> {
  const entries = Object.entries(map);
  if (entries.length <= maxEntries) return map;
  entries.sort((a, b) => b[1].updatedAtMs - a[1].updatedAtMs);
  return Object.fromEntries(entries.slice(0, maxEntries));
}

function resolveSelfWorkerSpawnArgs(selfScriptPath: string, workerArgs: readonly string[]): string[] | null {
  const execArgv = process.execArgv.length > 0 ? process.execArgv : ['--no-warnings', '--no-deprecation'];
  if (existsSync(selfScriptPath)) {
    if (basename(selfScriptPath).startsWith('cliStatuslineEntrypoint.')) {
      return [...execArgv, selfScriptPath, ...workerArgs];
    }
    const sibling = join(dirname(selfScriptPath), 'terminal', 'statusline', 'cliStatuslineEntrypoint.mjs');
    if (existsSync(sibling)) {
      return [...execArgv, sibling, ...workerArgs];
    }
    return [...execArgv, selfScriptPath, 'statusline', ...workerArgs];
  }
  const invokedScript = process.argv[1] ?? '';
  if (invokedScript && basename(invokedScript) === 'statusline.mjs' && existsSync(invokedScript)) {
    return [...execArgv, invokedScript, ...workerArgs];
  }
  // Self-contained compiled CLI binary invoked via `piggercode statusline ...`
  return ['statusline', ...workerArgs];
}

function defaultSpawnBackground(
  selfScriptPath: string,
  workerArgs: readonly string[],
  onSpawnError: () => void,
): void {
  const spawnArgs = resolveSelfWorkerSpawnArgs(selfScriptPath, workerArgs);
  if (!spawnArgs) {
    onSpawnError();
    return;
  }
  const candidateTmp = tmpdir();
  const safeCwd = existsSync(candidateTmp) ? candidateTmp : (process.platform === 'win32' ? homedir() : '/');
  const child = spawn(process.execPath, spawnArgs, {
    cwd: safeCwd,
    detached: true,
    stdio: 'ignore',
  });
  child.on('error', () => {
    onSpawnError();
  });
  child.unref();
}

function maybeSchedulePanelRefresh(params: Readonly<{
  selfScriptPath: string;
  cacheDir: string;
  lockPath: string;
  nowMs: number;
  snapshot: PersistedPanelSnapshot | null;
  localCwdForGit: string | null;
  transcriptPathForActivity: string | null;
  payload: SnapshotRefreshPayload;
  spawnBackground?: (args: string[]) => void;
}>): void {
  const { snapshot, nowMs, localCwdForGit, transcriptPathForActivity } = params;
  const ttlMs = snapshot?.complete ? SNAPSHOT_COMPLETE_TTL_MS : SNAPSHOT_PARTIAL_TTL_MS;
  const missingGit = Boolean(localCwdForGit && (!snapshot || !(localCwdForGit in snapshot.gitByCwd)));
  const missingActivity = Boolean(
    transcriptPathForActivity
      && (!snapshot?.claudeActivityByTranscript || !(transcriptPathForActivity in snapshot.claudeActivityByTranscript)),
  );
  const isStale = !snapshot || nowMs - snapshot.updatedAtMs >= ttlMs || missingGit || missingActivity;
  if (!isStale) return;

  const lockToken = tryAcquireSnapshotLock(params.lockPath, params.cacheDir, nowMs);
  if (!lockToken) return;
  const workerArgs = ['__refresh-panel-snapshot', encodeRefreshArg({ ...params.payload, lockToken })];
  const cleanupLock = () => releaseSnapshotLockIfOwned(params.lockPath, lockToken);
  try {
    if (params.spawnBackground) {
      params.spawnBackground(workerArgs);
    } else {
      defaultSpawnBackground(params.selfScriptPath, workerArgs, cleanupLock);
    }
  } catch {
    cleanupLock();
  }
}

function refreshPanelSnapshotSync(
  req: SnapshotRefreshPayload,
  deps?: CliStatuslineEntrypointDeps,
): void {
  const cacheDir = deps?.cacheDir ?? req.cacheDir ?? defaultStatuslineCacheDir();
  const roots = deps?.roots ?? req.roots ?? resolveDefaultProviderSpendRoots(req.provider, process.env, homedir(), req.transcriptPath);
  const { snapshotPath, lockPath } = panelSnapshotPaths(cacheDir, req.provider, roots);
  try {
    const now = deps?.now ?? new Date();
    const nowMs = now.getTime();
    const prev = readPanelSnapshot(snapshotPath);
    const spendSnap = scanProviderSpend({
      provider: req.provider,
      roots,
      cacheDir,
      now,
      fiveHourWindowStartMs: req.fiveHourStart,
      sevenDayWindowStartMs: req.sevenDayStart,
      priorityConversationId: req.conversationId,
      transcriptPath: req.transcriptPath,
      budgetMs: BACKGROUND_SCAN_BUDGET_MS,
      shouldPersist: () => ownsSnapshotLock(lockPath, req.lockToken),
    });

    const gitByCwd: Record<string, { summary: GitSummary | null; updatedAtMs: number }> = {
      ...(prev?.gitByCwd ?? {}),
    };
    if (req.cwd && !isSharedOrNetworkMount(req.cwd)) {
      gitByCwd[req.cwd] = {
        summary: readGitSummary(req.cwd, {
          ...(deps?.gitSkipSubprocess ? { skipSubprocess: true } : {}),
          timeoutMs: 800,
        }),
        updatedAtMs: nowMs,
      };
    }

    const claudeActivityByTranscript: Record<string, { activity: ClaudeTranscriptActivity; updatedAtMs: number }> = {
      ...(prev?.claudeActivityByTranscript ?? {}),
    };
    if (req.provider === 'claude' && req.transcriptPath) {
      claudeActivityByTranscript[req.transcriptPath] = {
        activity: readClaudeTranscriptActivity(req.transcriptPath),
        updatedAtMs: nowMs,
      };
    }

    if (ownsSnapshotLock(lockPath, req.lockToken)) {
      writePanelSnapshotAtomic(snapshotPath, {
        version: PANEL_SNAPSHOT_VERSION,
        updatedAtMs: nowMs,
        complete: spendSnap.complete,
        fiveHourUsd: spendSnap.fiveHourUsd,
        sevenDayUsd: spendSnap.sevenDayUsd,
        monthUsd: spendSnap.monthUsd,
        allUsd: spendSnap.allUsd,
        recentMinutesUsd: { ...spendSnap.recentMinutesUsd },
        sessionUsdByConversation: { ...spendSnap.sessionUsdByConversation },
        gitByCwd: pruneBoundedMap(gitByCwd, MAX_CACHED_CWDS),
        ...(req.provider === 'claude'
          ? { claudeActivityByTranscript: pruneBoundedMap(claudeActivityByTranscript, MAX_CACHED_TRANSCRIPTS) }
          : {}),
      });
    }
  } finally {
    releaseSnapshotLockIfOwned(lockPath, req.lockToken);
  }
}

export async function runCliStatuslineEntrypoint(
  argv: readonly string[],
  deps?: CliStatuslineEntrypointDeps,
): Promise<void> {
  const mode = argv[0]?.trim() ?? '';
  const selfScriptPath = fileURLToPath(import.meta.url);
  const writeStdout = deps?.writeStdout ?? ((text: string) => {
    process.stdout.write(text);
  });

  if (mode === '__refresh-claude-quota') {
    const rawClaudeDir = argv[1]?.trim() || process.env.CLAUDE_CONFIG_DIR?.trim() || '';
    const claudeConfigDir = (rawClaudeDir ? expandHomeDirPath(rawClaudeDir, process.env) : '') || join(homedir(), '.claude');
    await refreshClaudeQuotaCacheFile({ claudeConfigDir, ...(deps?.cacheDir ? { cacheDir: deps.cacheDir } : {}) });
    return;
  }

  if (mode === '__refresh-panel-snapshot') {
    const req = decodeRefreshArg(argv[1]);
    if (req) {
      refreshPanelSnapshotSync(req, deps);
    }
    return;
  }

  if (mode === 'codex') {
    await runCodexStatuslineMcpStdioServer();
    return;
  }

  if (mode === 'claude') {
    const raw = deps?.stdinText ?? (await readStdinText());
    if (!raw.trim()) return;
    let payload: ClaudeStatusPayload & Record<string, unknown>;
    try {
      payload = JSON.parse(raw) as ClaudeStatusPayload & Record<string, unknown>;
    } catch {
      return;
    }
    const now = deps?.now ?? new Date();
    const nowMs = now.getTime();
    const cacheDir = deps?.cacheDir ?? defaultStatuslineCacheDir();
    const quota = resolveClaudeQuotaNonBlocking({
      liveRateLimits: payload.rate_limits,
      cacheDir,
      entrypointScriptPath: selfScriptPath,
      nowMs,
    });
    const fiveHourStart = windowStartFromResetIso(quota?.fiveHour?.resetsAt, FIVE_HOURS_MS, nowMs);
    const sevenDayStart = windowStartFromResetIso(quota?.sevenDay?.resetsAt, SEVEN_DAYS_MS, nowMs);
    const sessionId = typeof payload.session_id === 'string' ? payload.session_id : '';
    const transcriptPath = typeof payload.transcript_path === 'string' ? payload.transcript_path : null;
    const cwd = payload.workspace?.project_dir ?? payload.workspace?.current_dir ?? payload.cwd ?? null;
    const localCwd = cwd && !isSharedOrNetworkMount(cwd) ? cwd : null;
    const roots = deps?.roots ?? resolveDefaultProviderSpendRoots('claude', process.env, homedir(), transcriptPath);
    const { snapshotPath, lockPath } = panelSnapshotPaths(cacheDir, 'claude', roots);
    const snap = readPanelSnapshot(snapshotPath);

    maybeSchedulePanelRefresh({
      selfScriptPath,
      cacheDir,
      lockPath,
      nowMs,
      snapshot: snap,
      localCwdForGit: localCwd,
      transcriptPathForActivity: transcriptPath,
      payload: {
        provider: 'claude',
        cwd,
        conversationId: sessionId || null,
        transcriptPath,
        fiveHourStart,
        sevenDayStart,
        ...(deps?.cacheDir ? { cacheDir: deps.cacheDir } : {}),
        ...(deps?.roots ? { roots: deps.roots } : {}),
      },
      spawnBackground: deps?.spawnBackground,
    });

    // Read here rather than in the background refresh so the first frame after a resume or a
    // compaction already shows the rebuild cost.
    const transcriptCache =
      transcriptPath && claudePayloadLacksUsage(payload) && !isSharedOrNetworkMount(transcriptPath)
        ? readClaudeTranscriptCacheState(transcriptPath)
        : null;

    const output = renderClaudePanel(payload, {
      quota: quota
        ? {
            ...(quota.fiveHour ? { five_hour: { utilization: quota.fiveHour.utilization, resets_at: quota.fiveHour.resetsAt } } : {}),
            ...(quota.sevenDay ? { seven_day: { utilization: quota.sevenDay.utilization, resets_at: quota.sevenDay.resetsAt } } : {}),
            scoped: quota.scoped,
          }
        : null,
      spend: snap
        ? {
            fiveHourUsd: fiveHourStart !== null ? spendSinceTimestamp(snap.recentMinutesUsd, fiveHourStart) : snap.fiveHourUsd,
            sevenDayUsd: sevenDayStart !== null ? spendSinceTimestamp(snap.recentMinutesUsd, sevenDayStart) : snap.sevenDayUsd,
            monthUsd: snap.monthUsd,
            allUsd: snap.allUsd,
            sessionUsd: sessionId ? (snap.sessionUsdByConversation[sessionId] ?? 0) : 0,
          }
        : { fiveHourUsd: 0, sevenDayUsd: 0, monthUsd: 0, allUsd: 0, sessionUsd: 0 },
      git: localCwd ? (snap?.gitByCwd[localCwd]?.summary ?? null) : null,
      activity: (transcriptPath ? snap?.claudeActivityByTranscript?.[transcriptPath]?.activity : undefined)
        ?? { tools: [], agents: [], todo: null },
      accountLabel: resolveConnectedClaudeAccountLabel(process.env),
      columns: readTerminalColumns(),
      now,
      transcriptCache,
    });
    if (output) {
      writeStdout(`${output}\n`);
    }
    return;
  }

  if (mode === 'agy') {
    const raw = deps?.stdinText ?? (await readStdinText());
    if (!raw.trim()) return;
    let payload: AgyStatusPayload & { transcript_path?: string };
    try {
      payload = JSON.parse(raw) as AgyStatusPayload & { transcript_path?: string };
    } catch {
      return;
    }
    const now = deps?.now ?? new Date();
    const nowMs = now.getTime();
    const g5Reset = payload.quota?.['gemini-5h']?.reset_in_seconds;
    const g7Reset = payload.quota?.['gemini-weekly']?.reset_in_seconds;
    const fiveHourStart = typeof g5Reset === 'number' && g5Reset > 0 ? nowMs + g5Reset * 1000 - FIVE_HOURS_MS : null;
    const sevenDayStart = typeof g7Reset === 'number' && g7Reset > 0 ? nowMs + g7Reset * 1000 - SEVEN_DAYS_MS : null;

    const convId = payload.conversation_id ?? '';
    const transcriptPath = typeof payload.transcript_path === 'string' ? payload.transcript_path : null;
    const cwd = payload.workspace?.project_dir ?? payload.workspace?.current_dir ?? payload.cwd ?? null;
    const localCwd = cwd && !isSharedOrNetworkMount(cwd) ? cwd : null;
    const cacheDir = deps?.cacheDir ?? defaultStatuslineCacheDir();
    const roots = deps?.roots ?? resolveDefaultProviderSpendRoots('agy', process.env, homedir(), transcriptPath);
    const { snapshotPath, lockPath } = panelSnapshotPaths(cacheDir, 'agy', roots);
    const snap = readPanelSnapshot(snapshotPath);

    maybeSchedulePanelRefresh({
      selfScriptPath,
      cacheDir,
      lockPath,
      nowMs,
      snapshot: snap,
      localCwdForGit: localCwd,
      transcriptPathForActivity: null,
      payload: {
        provider: 'agy',
        cwd,
        conversationId: convId || null,
        transcriptPath,
        fiveHourStart,
        sevenDayStart,
        ...(deps?.cacheDir ? { cacheDir: deps.cacheDir } : {}),
        ...(deps?.roots ? { roots: deps.roots } : {}),
      },
      spawnBackground: deps?.spawnBackground,
    });

    const output = renderAgyPanel(payload, {
      spend: snap
        ? {
            fiveHourUsd: fiveHourStart !== null ? spendSinceTimestamp(snap.recentMinutesUsd, fiveHourStart) : snap.fiveHourUsd,
            sevenDayUsd: sevenDayStart !== null ? spendSinceTimestamp(snap.recentMinutesUsd, sevenDayStart) : snap.sevenDayUsd,
            monthUsd: snap.monthUsd,
            allUsd: snap.allUsd,
            sessionUsd: convId ? (snap.sessionUsdByConversation[convId] ?? 0) : 0,
          }
        : { fiveHourUsd: 0, sevenDayUsd: 0, monthUsd: 0, allUsd: 0, sessionUsd: 0 },
      git: localCwd ? (snap?.gitByCwd[localCwd]?.summary ?? null) : null,
      columns: readTerminalColumns(payload.terminal_width),
      now,
    });
    if (output) {
      writeStdout(`${output}\n`);
    }
  }
}

function isDirectCliExecution(): boolean {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  try {
    return realpathSync.native(fileURLToPath(import.meta.url)) === realpathSync.native(argv1);
  } catch {
    return false;
  }
}

if (process.env.PIGGERCODE_CLI_DIST_INTEGRITY_PROBE !== '1' && isDirectCliExecution()) {
  const relocatedArgv = relocateStatuslineProcessCwd(process.argv.slice(2));
  void runCliStatuslineEntrypoint(relocatedArgv).catch((err) => {
    try {
      const cacheDir = defaultStatuslineCacheDir();
      mkdirSync(cacheDir, { recursive: true });
      const outPath = join(cacheDir, 'statusline-last-error.json');
      const tmpPath = `${outPath}.${process.pid}-${randomUUID().slice(0, 8)}.tmp`;
      writeFileSync(
        tmpPath,
        `${JSON.stringify(
          {
            at: new Date().toISOString(),
            mode: (process.argv[2] ?? '').trim(),
            phase: 'direct_entrypoint_error',
            message: err instanceof Error ? err.message : String(err),
          },
          null,
          2,
        )}\n`,
        'utf8',
      );
      try {
        renameSync(tmpPath, outPath);
      } catch {
        rmSync(tmpPath, { force: true });
      }
    } catch {
      // Best-effort error record.
    }
    if (process.env.PIGGERCODE_STATUSLINE_DEBUG === '1') {
      throw err;
    }
    process.exitCode = 0;
  });
}
