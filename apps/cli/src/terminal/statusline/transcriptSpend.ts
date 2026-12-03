import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import { expandHomeDirPath } from '@piggercode/cli-common/expandHomeDirPath';

import { estimateTokenCost, PRICING_SCHEMA_VERSION, resolveModelFamily } from './pricing';

export type StatuslineProviderKind = 'claude' | 'codex' | 'agy';

export type ProviderSpendSnapshot = Readonly<{
  fiveHourUsd: number;
  sevenDayUsd: number;
  monthUsd: number;
  allUsd: number;
  recentMinutesUsd: Readonly<Record<string, number>>;
  recentByFamilyMinutesUsd: Readonly<Record<string, Record<string, number>>>;
  sessionUsdByConversation: Readonly<Record<string, number>>;
  complete: boolean;
}>;

type CachedTurnRecord = Readonly<{
  id: string;
  tsMs: number;
  usd: number;
  family: string;
}>;

type CachedFileState = {
  size: number;
  mtimeMs: number;
  offset: number;
  partial?: boolean;
  conversationId: string;
  lastModel?: string;
  lastCumulativeTokens?: number;
  allUsd: number;
  byMonthUsd: Record<string, number>;
  recentFamilyMinutes: Record<string, Record<string, number>>;
  tailRecords: CachedTurnRecord[];
};

type ProviderSpendCacheFile = {
  version: number;
  pricingVersion: number;
  files: Record<string, CachedFileState>;
};

const CACHE_SCHEMA_VERSION = 2;
const FIVE_HOURS_MS = 5 * 3_600_000;
const SEVEN_DAYS_MS = 7 * 24 * 3_600_000;
const RECENT_RETENTION_MS = 8 * 24 * 3_600_000;
const DORMANT_TAIL_PRUNE_MS = 3_600_000;
const MAX_TAIL_RECORDS = 64;
const READ_CHUNK_BYTES = 4 * 1024 * 1024;

const CLAUDE_NEEDLE_BUF = Buffer.from('"usage"');
const CODEX_NEEDLE_A_BUF = Buffer.from('"token_count"');
const CODEX_NEEDLE_B_BUF = Buffer.from('"turn_context"');
const AGY_NEEDLE_A_BUF = Buffer.from('"input_tokens"');
const AGY_NEEDLE_B_BUF = Buffer.from('"output_tokens"');

export function defaultStatuslineCacheDir(home: string = homedir()): string {
  const rawXdg = process.env.XDG_CACHE_HOME?.trim();
  const base = (rawXdg ? expandHomeDirPath(rawXdg, process.env) : '') || join(home, '.cache');
  return join(base, 'piggercode', 'statusline');
}

function shortRootsKey(provider: StatuslineProviderKind, roots: readonly string[]): string {
  const hash = createHash('sha256').update(roots.join('\0')).digest('hex').slice(0, 12);
  return `spend-${provider}-${hash}.json`;
}

function monthKeyLocal(tsMs: number): string {
  const d = new Date(tsMs);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function readCacheJson(filePath: string): ProviderSpendCacheFile | null {
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as ProviderSpendCacheFile;
    if (
      parsed
      && parsed.version === CACHE_SCHEMA_VERSION
      && parsed.pricingVersion === PRICING_SCHEMA_VERSION
      && parsed.files
      && typeof parsed.files === 'object'
    ) {
      return parsed;
    }
  } catch {
    // Rebuild cleanly when absent or corrupt.
  }
  return null;
}

const STALE_TMP_MAX_AGE_MS = 60_000;

function pruneStaleTmpFiles(dir: string, prefix: string, nowMs: number): void {
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.startsWith(prefix) || !entry.name.endsWith('.tmp')) continue;
      const fullPath = join(dir, entry.name);
      try {
        if (nowMs - statSync(fullPath).mtimeMs >= STALE_TMP_MAX_AGE_MS) {
          rmSync(fullPath, { force: true });
        }
      } catch {
        // Ignore concurrent removal.
      }
    }
  } catch {
    // Ignore unreadable cache directory.
  }
}

function writeCacheJsonAtomic(filePath: string, payload: ProviderSpendCacheFile): void {
  const dir = dirname(filePath);
  const tmp = `${filePath}.${process.pid}.tmp`;
  try {
    mkdirSync(dir, { recursive: true });
    pruneStaleTmpFiles(dir, `${basename(filePath)}.`, Date.now());
    writeFileSync(tmp, JSON.stringify(payload), 'utf8');
    renameSync(tmp, filePath);
  } catch {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // Ignore cleanup failure.
    }
  }
}

function collectTranscriptFiles(provider: StatuslineProviderKind, roots: readonly string[]): Array<{ path: string; conversationId: string }> {
  const found: Array<{ path: string; conversationId: string }> = [];
  const seen = new Set<string>();

  const pushUnique = (filePath: string, conversationId: string) => {
    if (seen.has(filePath)) return;
    seen.add(filePath);
    found.push({ path: filePath, conversationId });
  };

  for (const root of roots) {
    if (!root || !existsSync(root)) continue;
    if (provider === 'claude') {
      let projectDirs: string[] = [];
      try {
        projectDirs = readdirSync(root, { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => join(root, d.name));
      } catch {
        continue;
      }
      for (const proj of projectDirs) {
        try {
          for (const entry of readdirSync(proj, { withFileTypes: true })) {
            if (entry.isFile() && entry.name.endsWith('.jsonl')) {
              pushUnique(join(proj, entry.name), entry.name.slice(0, -'.jsonl'.length));
            }
          }
        } catch {
          // Ignore unreadable project directory.
        }
      }
    } else if (provider === 'codex') {
      const walk = (dir: string, depth: number) => {
        if (depth > 4) return;
        let entries;
        try {
          entries = readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          const full = join(dir, entry.name);
          if (entry.isDirectory()) {
            walk(full, depth + 1);
          } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
            const uuidMatch = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(entry.name);
            pushUnique(full, uuidMatch?.[1] ?? entry.name.slice(0, -'.jsonl'.length));
          }
        }
      };
      walk(root, 0);
    } else {
      let convDirs;
      try {
        convDirs = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory());
      } catch {
        continue;
      }
      for (const conv of convDirs) {
        const transcript = join(root, conv.name, '.system_generated', 'logs', 'transcript.jsonl');
        if (existsSync(transcript)) {
          pushUnique(transcript, conv.name);
        }
      }
    }
  }
  return found;
}

function bufferMightMatchProvider(provider: StatuslineProviderKind, slice: Buffer): boolean {
  if (provider === 'claude') return slice.includes(CLAUDE_NEEDLE_BUF);
  if (provider === 'codex') return slice.includes(CODEX_NEEDLE_A_BUF) || slice.includes(CODEX_NEEDLE_B_BUF);
  return slice.includes(AGY_NEEDLE_A_BUF) || slice.includes(AGY_NEEDLE_B_BUF);
}

function lineMightMatchProvider(provider: StatuslineProviderKind, line: string): boolean {
  if (provider === 'claude') return line.includes('"usage"');
  if (provider === 'codex') return line.includes('"token_count"') || line.includes('"turn_context"');
  return line.includes('"input_tokens"') || line.includes('"output_tokens"');
}

function streamIncrementalMatchingLines(
  provider: StatuslineProviderKind,
  filePath: string,
  startOffset: number,
  fileSize: number,
  onLine: (line: string) => void,
  deadlineMs?: number,
): Readonly<{ nextOffset: number; hitBudget: boolean }> {
  if (fileSize <= startOffset) return { nextOffset: startOffset, hitBudget: false };
  const buf = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, Math.max(4096, fileSize - startOffset)));
  let fd: number | null = null;
  let pos = startOffset;
  let chunksProcessed = 0;
  let hitBudget = false;
  try {
    fd = openSync(filePath, 'r');
    while (pos < fileSize) {
      if (chunksProcessed > 0 && deadlineMs !== undefined && Date.now() >= deadlineMs) {
        hitBudget = true;
        break;
      }
      const toRead = Math.min(buf.length, fileSize - pos);
      const bytesRead = readSync(fd, buf, 0, toRead, pos);
      if (bytesRead <= 0) break;

      const slice = buf.subarray(0, bytesRead);
      const lastNl = slice.lastIndexOf(0x0a);
      if (lastNl >= 0) {
        const completeSlice = slice.subarray(0, lastNl);
        if (bufferMightMatchProvider(provider, completeSlice)) {
          const text = completeSlice.toString('utf8');
          let lineStart = 0;
          while (lineStart <= text.length) {
            const nl = text.indexOf('\n', lineStart);
            const line = nl < 0 ? text.slice(lineStart) : text.slice(lineStart, nl);
            if (line.length > 0 && lineMightMatchProvider(provider, line)) {
              onLine(line);
            }
            if (nl < 0) break;
            lineStart = nl + 1;
          }
        }
        pos += lastNl + 1;
        chunksProcessed += 1;
        continue;
      }

      // Single line exceeds chunk buffer (e.g. multi-MB base64 tool output) or partial trailing line at EOF.
      if (pos + bytesRead >= fileSize) {
        // Incomplete line at EOF; wait until writer flushes '\n'.
        break;
      }

      const longParts: Buffer[] = [Buffer.from(slice)];
      let scanPos = pos + bytesRead;
      let foundTerminator = false;
      while (scanPos < fileSize) {
        const n = readSync(fd, buf, 0, Math.min(buf.length, fileSize - scanPos), scanPos);
        if (n <= 0) break;
        const sub = buf.subarray(0, n);
        const nl = sub.indexOf(0x0a);
        if (nl >= 0) {
          longParts.push(Buffer.from(sub.subarray(0, nl)));
          scanPos += nl + 1;
          foundTerminator = true;
          break;
        }
        longParts.push(Buffer.from(sub));
        scanPos += n;
      }
      if (!foundTerminator) {
        break;
      }
      if (longParts.some((part) => bufferMightMatchProvider(provider, part))) {
        const fullLine = Buffer.concat(longParts).toString('utf8');
        if (lineMightMatchProvider(provider, fullLine)) {
          onLine(fullLine);
        }
      }
      pos = scanPos;
      chunksProcessed += 1;
    }
    return { nextOffset: pos, hitBudget };
  } catch {
    return { nextOffset: pos, hitBudget };
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors.
      }
    }
  }
}

function addUsdToState(state: CachedFileState, tsMs: number, family: string, deltaUsd: number, recentMinCutoff: number): void {
  if (deltaUsd === 0) return;
  state.allUsd = Math.max(0, state.allUsd + deltaUsd);
  const mKey = monthKeyLocal(tsMs);
  const nextMonthVal = (state.byMonthUsd[mKey] ?? 0) + deltaUsd;
  if (nextMonthVal > 1e-9) state.byMonthUsd[mKey] = nextMonthVal;
  else delete state.byMonthUsd[mKey];

  const minBucket = Math.floor(tsMs / 60_000);
  if (minBucket >= recentMinCutoff) {
    const famMap = (state.recentFamilyMinutes[family] ??= {});
    const minKey = String(minBucket);
    const nextMinVal = (famMap[minKey] ?? 0) + deltaUsd;
    if (nextMinVal > 1e-9) famMap[minKey] = nextMinVal;
    else delete famMap[minKey];
  }
}

function pruneRecentMinutesInState(state: CachedFileState, recentMinCutoff: number): boolean {
  let changed = false;
  for (const [family, famMap] of Object.entries(state.recentFamilyMinutes)) {
    for (const minKey of Object.keys(famMap)) {
      if (Number(minKey) < recentMinCutoff) {
        delete famMap[minKey];
        changed = true;
      }
    }
    if (Object.keys(famMap).length === 0) {
      delete state.recentFamilyMinutes[family];
      changed = true;
    }
  }
  return changed;
}

function createTurnIngestor(state: CachedFileState, recentMinCutoff: number) {
  const seenById = new Map<string, CachedTurnRecord>();
  for (const rec of state.tailRecords) {
    seenById.set(rec.id, rec);
  }
  return {
    upsert(record: CachedTurnRecord): void {
      const existing = seenById.get(record.id);
      if (existing) {
        if (record.tsMs < existing.tsMs || record.usd < existing.usd) return;
        addUsdToState(state, existing.tsMs, existing.family, -existing.usd, recentMinCutoff);
        seenById.delete(record.id);
      }
      addUsdToState(state, record.tsMs, record.family, record.usd, recentMinCutoff);
      seenById.set(record.id, record);
    },
    finalize(nowMs: number, isPartial = false): void {
      if (!isPartial && state.mtimeMs < nowMs - DORMANT_TAIL_PRUNE_MS) {
        state.tailRecords = [];
        return;
      }
      const all = [...seenById.values()];
      state.tailRecords = all.length > MAX_TAIL_RECORDS ? all.slice(all.length - MAX_TAIL_RECORDS) : all;
    },
  };
}

function ingestClaudeLine(
  state: CachedFileState,
  line: string,
  ingestor: ReturnType<typeof createTurnIngestor>,
): void {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return;
  }
  if (parsed.type === 'progress') return;
  const tsMs = typeof parsed.timestamp === 'string' ? Date.parse(parsed.timestamp) : Number.NaN;
  const message = parsed.message as Record<string, unknown> | undefined;
  const id = typeof message?.id === 'string' ? message.id : '';
  const usage = message?.usage as Record<string, unknown> | undefined;
  if (!id || !usage || !Number.isFinite(tsMs)) return;

  const model = typeof message?.model === 'string' ? message.model : state.lastModel ?? 'claude-sonnet-5-5';
  state.lastModel = model;
  const cacheCreation = (usage.cache_creation as Record<string, unknown> | undefined) ?? {};
  const ccTotal = typeof usage.cache_creation_input_tokens === 'number' ? usage.cache_creation_input_tokens : 0;
  let cc5 = typeof cacheCreation.ephemeral_5m_input_tokens === 'number' ? cacheCreation.ephemeral_5m_input_tokens : 0;
  const cc1h = typeof cacheCreation.ephemeral_1h_input_tokens === 'number' ? cacheCreation.ephemeral_1h_input_tokens : 0;
  if (ccTotal > 0 && cc5 + cc1h === 0) cc5 = ccTotal;

  const cost = estimateTokenCost(model, {
    inputTokens: typeof usage.input_tokens === 'number' ? usage.input_tokens : 0,
    outputTokens: typeof usage.output_tokens === 'number' ? usage.output_tokens : 0,
    cacheWrite5mTokens: cc5,
    cacheWrite1hTokens: cc1h,
    cacheReadTokens: typeof usage.cache_read_input_tokens === 'number' ? usage.cache_read_input_tokens : 0,
    fastMode: usage.speed === 'fast',
  });

  ingestor.upsert({
    id,
    tsMs,
    usd: cost.totalUsd,
    family: resolveModelFamily(model),
  });
}

function ingestCodexLine(
  state: CachedFileState,
  line: string,
  recentMinCutoff: number,
): void {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return;
  }
  const type = parsed.type;
  const payload = parsed.payload as Record<string, unknown> | undefined;
  if (type === 'turn_context' && payload && typeof payload.model === 'string') {
    state.lastModel = payload.model;
    return;
  }
  if (type !== 'event_msg' || payload?.type !== 'token_count') return;
  const info = payload.info as Record<string, unknown> | undefined;
  const totalUsage = info?.total_token_usage as Record<string, unknown> | undefined;
  const lastUsage = info?.last_token_usage as Record<string, unknown> | undefined;
  if (!lastUsage) return;

  const cumulative = typeof totalUsage?.total_tokens === 'number' ? totalUsage.total_tokens : null;
  if (cumulative !== null) {
    if (state.lastCumulativeTokens !== undefined && cumulative <= state.lastCumulativeTokens) {
      return;
    }
    state.lastCumulativeTokens = cumulative;
  }

  const tsMs = typeof parsed.timestamp === 'string' ? Date.parse(parsed.timestamp) : Date.now();
  if (!Number.isFinite(tsMs)) return;
  const rawInput = typeof lastUsage.input_tokens === 'number' ? lastUsage.input_tokens : 0;
  const cachedInput = typeof lastUsage.cached_input_tokens === 'number' ? lastUsage.cached_input_tokens : 0;
  const cacheWrite = typeof lastUsage.cache_write_input_tokens === 'number' ? lastUsage.cache_write_input_tokens : 0;
  const uncachedInput = Math.max(0, rawInput - cachedInput - cacheWrite);
  const outputTokens = typeof lastUsage.output_tokens === 'number' ? lastUsage.output_tokens : 0;
  const model = state.lastModel ?? 'gpt-6.2-sol';

  const cost = estimateTokenCost(model, {
    inputTokens: uncachedInput,
    cacheReadTokens: cachedInput,
    cacheWrite5mTokens: cacheWrite,
    outputTokens,
  });
  addUsdToState(state, tsMs, resolveModelFamily(model), cost.totalUsd, recentMinCutoff);
}

function ingestAgyLine(
  state: CachedFileState,
  line: string,
  ingestor: ReturnType<typeof createTurnIngestor>,
): void {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return;
  }
  const inTok = typeof parsed.input_tokens === 'number' ? parsed.input_tokens : 0;
  const outTok = typeof parsed.output_tokens === 'number' ? parsed.output_tokens : 0;
  const cacheTok = typeof parsed.cache_read_tokens === 'number' ? parsed.cache_read_tokens : 0;
  if (inTok <= 0 && outTok <= 0 && cacheTok <= 0) return;

  const stepId = parsed.step_index !== undefined ? String(parsed.step_index) : `${parsed.created_at ?? ''}:${inTok}:${outTok}`;
  const tsMs = typeof parsed.created_at === 'string' ? Date.parse(parsed.created_at) : Date.now();
  if (!Number.isFinite(tsMs)) return;
  const model = typeof parsed.model === 'string' && parsed.model ? parsed.model : state.lastModel ?? 'gemini-4-carbon';
  state.lastModel = model;

  const cost = estimateTokenCost(model, {
    inputTokens: inTok,
    cacheReadTokens: cacheTok,
    outputTokens: outTok,
  });
  ingestor.upsert({
    id: stepId,
    tsMs,
    usd: cost.totalUsd,
    family: resolveModelFamily(model),
  });
}

export function resolveAgyBrainRootFromTranscriptPath(transcriptPath: string | null | undefined): string | null {
  const trimmed = transcriptPath?.trim() ?? '';
  if (!trimmed) return null;
  const logsDir = dirname(trimmed);
  if (basename(logsDir) !== 'logs') return null;
  const sysDir = dirname(logsDir);
  if (basename(sysDir) !== '.system_generated') return null;
  const convDir = dirname(sysDir);
  const brainDir = dirname(convDir);
  return brainDir && brainDir !== convDir ? brainDir : null;
}

export function resolveDefaultProviderSpendRoots(
  provider: StatuslineProviderKind,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
  transcriptPath?: string | null,
): string[] {
  const roots = new Set<string>();
  const rawPiggerHome = env.PIGGERCODE_HOME_DIR?.trim();
  const piggerHome = (rawPiggerHome ? expandHomeDirPath(rawPiggerHome, env) : '') || join(home, '.piggercode');

  if (provider === 'claude') {
    const rawClaudeDir = env.CLAUDE_CONFIG_DIR?.trim();
    const activeClaudeDir = (rawClaudeDir ? expandHomeDirPath(rawClaudeDir, env) : '') || join(home, '.claude');
    roots.add(join(activeClaudeDir, 'projects'));
    roots.add(join(home, '.claude', 'projects'));
    const csHomes = join(piggerHome, 'connected-services', 'homes');
    if (existsSync(csHomes)) {
      try {
        for (const entry of readdirSync(csHomes, { withFileTypes: true })) {
          if (entry.isDirectory()) {
            const candidate = join(csHomes, entry.name, 'claude', 'projects');
            if (existsSync(candidate)) roots.add(candidate);
          }
        }
      } catch {
        // Ignore unreadable connected-service homes.
      }
    }
  } else if (provider === 'codex') {
    const rawCodexHome = env.CODEX_HOME?.trim();
    const activeCodexHome = (rawCodexHome ? expandHomeDirPath(rawCodexHome, env) : '') || join(home, '.codex');
    roots.add(join(activeCodexHome, 'sessions'));
    roots.add(join(home, '.codex', 'sessions'));
  } else {
    roots.add(join(home, '.gemini', 'antigravity-cli', 'brain'));
    roots.add(join(home, '.gemini', 'antigravity', 'brain'));
    const realHome = env.HOME?.trim();
    if (realHome && realHome !== home) {
      roots.add(join(realHome, '.gemini', 'antigravity-cli', 'brain'));
      roots.add(join(realHome, '.gemini', 'antigravity', 'brain'));
    }
    const fromTranscript = resolveAgyBrainRootFromTranscriptPath(transcriptPath);
    if (fromTranscript) {
      roots.add(fromTranscript);
    }
  }
  return [...roots];
}

export function scanProviderSpend(params: Readonly<{
  provider: StatuslineProviderKind;
  roots?: readonly string[];
  cacheDir?: string;
  now?: Date;
  fiveHourWindowStartMs?: number | null;
  sevenDayWindowStartMs?: number | null;
  priorityConversationId?: string | null;
  transcriptPath?: string | null;
  budgetMs?: number;
  shouldPersist?: () => boolean;
}>): ProviderSpendSnapshot {
  const scanStartPerfMs = Date.now();
  const deadlineMs = params.budgetMs !== undefined ? scanStartPerfMs + params.budgetMs : undefined;
  const now = params.now ?? new Date();
  const nowMs = now.getTime();
  const currentMonthKey = monthKeyLocal(nowMs);
  const fiveHourMinCutoff = Math.floor((params.fiveHourWindowStartMs ?? (nowMs - FIVE_HOURS_MS)) / 60_000);
  const sevenDayMinCutoff = Math.floor((params.sevenDayWindowStartMs ?? (nowMs - SEVEN_DAYS_MS)) / 60_000);
  const recentMinCutoff = Math.floor((nowMs - RECENT_RETENTION_MS) / 60_000);

  const roots = params.roots ?? resolveDefaultProviderSpendRoots(params.provider, process.env, homedir(), params.transcriptPath);
  const cacheDir = params.cacheDir ?? defaultStatuslineCacheDir();
  const cacheFile = join(cacheDir, shortRootsKey(params.provider, roots));
  const loaded = readCacheJson(cacheFile);
  const filesState: Record<string, CachedFileState> = loaded ? { ...loaded.files } : {};
  let dirty = !loaded;

  const discovered = collectTranscriptFiles(params.provider, roots);
  const activePaths = new Set<string>();
  const pendingFiles: Array<{ path: string; conversationId: string; size: number; mtimeMs: number; priority: number }> = [];
  const priorityId = params.priorityConversationId?.trim() || '';

  for (const item of discovered) {
    activePaths.add(item.path);
    let st;
    try {
      st = statSync(item.path);
    } catch {
      continue;
    }
    const prev = filesState[item.path];
    if (prev && !prev.partial && prev.size === st.size && prev.mtimeMs === st.mtimeMs) {
      continue;
    }
    pendingFiles.push({
      path: item.path,
      conversationId: item.conversationId || basename(item.path, '.jsonl'),
      size: st.size,
      mtimeMs: st.mtimeMs,
      priority: priorityId && item.conversationId === priorityId ? 1 : 0,
    });
  }

  pendingFiles.sort((a, b) => (b.priority - a.priority) || (b.mtimeMs - a.mtimeMs));

  let complete = true;
  for (let i = 0; i < pendingFiles.length; i += 1) {
    if (i > 0 && deadlineMs !== undefined && Date.now() >= deadlineMs) {
      complete = false;
      break;
    }
    const item = pendingFiles[i]!;
    const prev = filesState[item.path];
    const reset = !prev || item.size < prev.offset;
    const nextState: CachedFileState = reset
      ? {
          size: item.size,
          mtimeMs: item.mtimeMs,
          offset: 0,
          conversationId: item.conversationId,
          allUsd: 0,
          byMonthUsd: {},
          recentFamilyMinutes: {},
          tailRecords: [],
        }
      : {
          ...prev,
          size: item.size,
          mtimeMs: item.mtimeMs,
          byMonthUsd: { ...prev.byMonthUsd },
          recentFamilyMinutes: Object.fromEntries(
            Object.entries(prev.recentFamilyMinutes).map(([fam, buckets]) => [fam, { ...buckets }]),
          ),
          tailRecords: [...prev.tailRecords],
        };

    const ingestor = params.provider === 'codex' ? null : createTurnIngestor(nextState, recentMinCutoff);
    const { nextOffset, hitBudget } = streamIncrementalMatchingLines(
      params.provider,
      item.path,
      nextState.offset,
      item.size,
      (line) => {
        if (params.provider === 'claude') ingestClaudeLine(nextState, line, ingestor!);
        else if (params.provider === 'codex') ingestCodexLine(nextState, line, recentMinCutoff);
        else ingestAgyLine(nextState, line, ingestor!);
      },
      deadlineMs,
    );
    const isPartialSlice = hitBudget && nextOffset < item.size;
    ingestor?.finalize(nowMs, isPartialSlice);
    nextState.offset = nextOffset;
    if (isPartialSlice) {
      nextState.partial = true;
      complete = false;
    } else {
      delete nextState.partial;
    }
    filesState[item.path] = nextState;
    dirty = true;
    if (hitBudget && nextOffset < item.size) {
      break;
    }
  }

  for (const [cachedPath, fileState] of Object.entries(filesState)) {
    if (!activePaths.has(cachedPath)) {
      delete filesState[cachedPath];
      dirty = true;
      continue;
    }
    if (pruneRecentMinutesInState(fileState, recentMinCutoff)) {
      dirty = true;
    }
    if (!fileState.partial && fileState.tailRecords.length > 0 && fileState.mtimeMs < nowMs - DORMANT_TAIL_PRUNE_MS) {
      fileState.tailRecords = [];
      dirty = true;
    }
  }

  if (dirty && (params.shouldPersist ? params.shouldPersist() : true)) {
    writeCacheJsonAtomic(cacheFile, {
      version: CACHE_SCHEMA_VERSION,
      pricingVersion: PRICING_SCHEMA_VERSION,
      files: filesState,
    });
  }

  let fiveHourUsd = 0;
  let sevenDayUsd = 0;
  let monthUsd = 0;
  let allUsd = 0;
  const recentMinutesUsd: Record<string, number> = {};
  const recentByFamilyMinutesUsd: Record<string, Record<string, number>> = {};
  const sessionUsdByConversation: Record<string, number> = {};

  for (const fileState of Object.values(filesState)) {
    allUsd += fileState.allUsd;
    monthUsd += fileState.byMonthUsd[currentMonthKey] ?? 0;
    sessionUsdByConversation[fileState.conversationId] =
      (sessionUsdByConversation[fileState.conversationId] ?? 0) + fileState.allUsd;

    for (const [family, famMap] of Object.entries(fileState.recentFamilyMinutes)) {
      const targetFam = (recentByFamilyMinutesUsd[family] ??= {});
      for (const [minKey, usd] of Object.entries(famMap)) {
        const minNum = Number(minKey);
        if (minNum < recentMinCutoff) continue;
        recentMinutesUsd[minKey] = (recentMinutesUsd[minKey] ?? 0) + usd;
        targetFam[minKey] = (targetFam[minKey] ?? 0) + usd;
        if (minNum >= sevenDayMinCutoff) sevenDayUsd += usd;
        if (minNum >= fiveHourMinCutoff) fiveHourUsd += usd;
      }
    }
  }

  return {
    fiveHourUsd,
    sevenDayUsd,
    monthUsd,
    allUsd,
    recentMinutesUsd,
    recentByFamilyMinutesUsd,
    sessionUsdByConversation,
    complete,
  };
}

export function spendSinceTimestamp(recentMinutesUsd: Readonly<Record<string, number>>, startMs: number): number {
  const firstMinute = Math.round(startMs / 60_000);
  let sum = 0;
  for (const [minuteStr, usd] of Object.entries(recentMinutesUsd)) {
    if (Number(minuteStr) >= firstMinute) sum += usd;
  }
  return sum;
}
