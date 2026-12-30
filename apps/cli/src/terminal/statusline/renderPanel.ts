import type { PanelActivitySummary } from './claudeActivity';
import type { ClaudeCacheTtl, ClaudeTranscriptCacheState } from './claudeTranscriptCache';
import type { GitSummary } from './gitInfo';
import { estimateTokenCost, formatUsd, isClaudeModelName } from './pricing';

export type SpendView = Readonly<{
  fiveHourUsd: number;
  sevenDayUsd: number;
  monthUsd: number;
  allUsd: number;
  sessionUsd: number;
}>;

export type CodexUiElement =
  | Readonly<{
      type: 'text';
      props?: Readonly<{ color?: string | null; weight?: 'normal' | 'bold' | null; italic?: boolean | null }>;
      children: ReadonlyArray<CodexUiElement | null>;
    }>
  | Readonly<{
      type: 'row';
      props: Readonly<{ gap: number; wrap?: 'nowrap' | 'wrap' }>;
      children: ReadonlyArray<CodexUiElement | null>;
    }>
  | string;

type Rgb = readonly [number, number, number];

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\u001b\[[0-9;]*m/g;
const RESET = '\u001b[0m';
const COLUMN_GAP = '   ';
const BAR_LABEL_WIDTH = 8;
const SPEND_COL_WIDTH = 6;

const PALETTE = {
  label: [128, 136, 152],
  dim: [100, 106, 120],
  track: [58, 62, 72],
  value: [214, 219, 228],
  cost: [232, 196, 104],
  model: [120, 196, 214],
  project: [226, 152, 98],
  branch: [168, 146, 222],
  account: [134, 196, 154],
  warn: [232, 168, 64],
  tool: [150, 182, 214],
  agent: [190, 150, 220],
} as const satisfies Record<string, Rgb>;

type PaletteName = keyof typeof PALETTE;

const USAGE_STOPS: ReadonlyArray<readonly [number, Rgb]> = [
  [0, [86, 156, 214]],
  [0.6, [224, 190, 90]],
  [1, [230, 104, 74]],
];

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function sgr([r, g, b]: Rgb, bold = false): string {
  return `\u001b[${bold ? '1;' : ''}38;2;${r};${g};${b}m`;
}

function rgbToHex([r, g, b]: Rgb): string {
  const hex = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

function paint(color: PaletteName, text: string, bold = false): string {
  return `${sgr(PALETTE[color], bold)}${text}${RESET}`;
}

function usageRgb(fraction: number): Rgb {
  const t = clamp(fraction, 0, 1);
  for (let i = 1; i < USAGE_STOPS.length; i += 1) {
    const [end, to] = USAGE_STOPS[i]!;
    const [start, from] = USAGE_STOPS[i - 1]!;
    if (t <= end) {
      const f = (t - start) / (end - start);
      return [
        Math.round(from[0] + (to[0] - from[0]) * f),
        Math.round(from[1] + (to[1] - from[1]) * f),
        Math.round(from[2] + (to[2] - from[2]) * f),
      ];
    }
  }
  return USAGE_STOPS[USAGE_STOPS.length - 1]![1];
}

function renderUsageBar(usedPct: number, width: number): string {
  const clamped = clamp(usedPct, 0, 100);
  let filled = Math.floor((clamped * width) / 100);
  if (clamped > 0 && filled === 0) filled = 1;
  let out = '';
  for (let i = 0; i < filled; i += 1) {
    out += `${sgr(usageRgb((i + 0.5) / width))}━`;
  }
  return `${out}${sgr(PALETTE.track)}${'─'.repeat(Math.max(0, width - filled))}${RESET}`;
}

function normalizeDisplayPercent(usedPct: number): number {
  const clamped = clamp(usedPct, 0, 100);
  if (clamped <= 0) return 0;
  if (clamped >= 100) return 100;
  // Avoid IEEE-754 `(1 - 0.91) * 100 === 8.999999999999996` truncating 9% -> 8%,
  // while never rounding 99.6% up to 100% before the limit is actually full.
  const rounded = Math.round(clamped - 1e-9);
  return clamp(rounded === 100 && clamped < 99.95 ? 99 : rounded, 0, 100);
}

function renderUsagePercent(usedPct: number, pad = true): string {
  const rounded = normalizeDisplayPercent(usedPct);
  const text = `${rounded}%`;
  return `${sgr(usageRgb(rounded / 100), true)}${pad ? text.padEnd(4) : text}${RESET}`;
}

function visibleLength(value: string): number {
  return value.replace(ANSI_RE, '').length;
}

function padVisible(value: string, width: number): string {
  return value + ' '.repeat(Math.max(0, width - visibleLength(value)));
}

function truncateVisible(value: string, maxCols: number): string {
  if (visibleLength(value) <= maxCols) return value;
  let out = '';
  let seen = 0;
  for (const part of value.split(/(\u001b\[[0-9;]*m)/)) {
    if (part.startsWith('\u001b[')) {
      out += part;
      continue;
    }
    for (const ch of part) {
      if (seen >= Math.max(1, maxCols - 1)) {
        return `${out}${RESET}${paint('dim', '…')}`;
      }
      out += ch;
      seen += 1;
    }
  }
  return out;
}

function shorten(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

export function formatDurationSpan(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return '<1m';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const remM = minutes % 60;
    return remM > 0 ? `${hours}h ${remM}m` : `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  const remH = hours % 24;
  return remH > 0 ? `${days}d ${remH}h` : `${days}d`;
}

function formatCompactSpan(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return '<1m';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const remM = minutes % 60;
    return remM > 0 ? `${hours}h${remM}m` : `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  const remH = hours % 24;
  return remH > 0 ? `${days}d${remH}h` : `${days}d`;
}

function formatTokensCompact(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 10_000) return `${Math.round(tokens / 1_000)}k`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(Math.trunc(tokens));
}

function barHead(label: string, usedPct: number | null, compact: boolean, pad = true): string {
  const width = compact ? 6 : 10;
  const paddedLabel = paint('label', label.padEnd(BAR_LABEL_WIDTH));
  if (usedPct === null || !Number.isFinite(usedPct)) {
    return `${paddedLabel}${renderUsageBar(0, width)} ${paint('dim', pad ? 'n/a'.padEnd(4) : 'n/a')}`;
  }
  return `${paddedLabel}${renderUsageBar(usedPct, width)} ${renderUsagePercent(usedPct, pad)}`;
}

function spendCol(usd: number): string {
  return paint('cost', formatUsd(usd).padEnd(SPEND_COL_WIDTH));
}

function formatResetCountdown(resetMs: number | null, compact: boolean): string {
  if (resetMs === null || !Number.isFinite(resetMs)) return '';
  if (resetMs <= 0) return ` ${paint('dim', 'reset, updating')}`;
  return ` ${paint('dim', compact ? 'resets' : 'resets in')} ${paint('value', formatDurationSpan(resetMs))}`;
}

function renderMoneyRightColumn(spend: SpendView): Readonly<{ session: string; month: string; all: string }> {
  const s = formatUsd(spend.sessionUsd);
  const m = formatUsd(spend.monthUsd);
  const a = formatUsd(spend.allUsd);
  const w = Math.max(s.length, m.length, a.length);
  return {
    session: `${paint('label', 'session')} ${paint('cost', s.padStart(w))}`,
    month: `${paint('label', 'month  ')} ${paint('cost', m.padStart(w))}`,
    all: `${paint('label', 'all    ')} ${paint('cost', a.padStart(w))}`,
  };
}

function layoutTwoColumnRows(
  rows: ReadonlyArray<Readonly<{ left: string; right?: string }>>,
  maxColumns: number,
): string | null {
  const multiColLeftWidth = Math.max(0, ...rows.filter((r) => r.right).map((r) => visibleLength(r.left)));
  const lines = rows.map((r) => (r.right ? `${padVisible(r.left, multiColLeftWidth)}${COLUMN_GAP}${r.right}` : r.left));
  const widest = Math.max(0, ...lines.map(visibleLength));
  if (widest > maxColumns) return null;
  return lines.join('\n');
}

function formatPlace(cwd: string | null | undefined, git: GitSummary | null | undefined): string {
  const folder = (cwd ?? '').split('/').filter(Boolean).at(-1) ?? '';
  let out = folder ? paint('project', folder) : '';
  if (git?.branch) {
    out += `${out ? ' ' : ''}${paint('branch', `⎇ ${git.branch}`)}`;
    if (git.dirty) out += paint('warn', '*');
    if (git.ahead > 0) out += paint('dim', ` ↑${git.ahead}`);
    if (git.behind > 0) out += paint('dim', ` ↓${git.behind}`);
  }
  return out;
}

function renderActivityLine(activity: PanelActivitySummary | null | undefined, maxColumns: number): string {
  if (!activity) return '';
  const groups: string[] = [];
  for (const tool of activity.tools) {
    const cleanName = tool.name.startsWith('mcp__') ? (tool.name.split('__').at(-1) ?? tool.name) : tool.name;
    groups.push(`${paint('warn', '◐')} ${paint('tool', cleanName)}${tool.target ? `  ${paint('dim', shorten(tool.target, 36))}` : ''}`);
  }
  for (const agent of activity.agents) {
    groups.push(`${paint('warn', '◐')} ${paint('agent', agent.label)}${agent.detail ? `  ${paint('dim', shorten(agent.detail, 32))}` : ''}`);
  }
  if (activity.todo) {
    groups.push(
      `${paint('warn', '▸')} ${paint('value', shorten(activity.todo.content, 44))} ${paint('dim', `(${activity.todo.doneCount}/${activity.todo.totalCount})`)}`,
    );
  }
  return groups.length > 0 ? truncateVisible(groups.join('    '), maxColumns) : '';
}

// ---------------------------------------------------------------------------
// 1. Claude Code multi-line ANSI panel
// ---------------------------------------------------------------------------

export type ClaudeStatusPayload = Readonly<{
  model?: string | Readonly<{ id?: string; display_name?: string }>;
  effort?: Readonly<{ level?: string }> | null;
  thinking?: Readonly<{ enabled?: boolean }> | null;
  prompt_cache?: Readonly<{
    warm?: boolean;
    caching_observed?: boolean;
    ttl?: string;
    expires_at?: number | null;
    recache_tokens_if_cold?: number | null;
  }> | null;
  workspace?: Readonly<{ current_dir?: string; project_dir?: string }>;
  cwd?: string;
  context_window?: Readonly<{
    used_percentage?: number | null;
    context_window_size?: number | null;
    total_input_tokens?: number | null;
    current_usage?: Readonly<{
      input_tokens?: number;
      output_tokens?: number;
      cache_creation_input_tokens?: number;
      cache_read_input_tokens?: number;
    }> | null;
  }>;
  cost?: Readonly<{ total_cost_usd?: number }>;
}>;

export type ClaudePanelQuotaInput = Readonly<{
  five_hour?: Readonly<{ utilization?: number; resets_at?: string | null }>;
  seven_day?: Readonly<{ utilization?: number; resets_at?: string | null }>;
  scoped?: ReadonlyArray<Readonly<{ name: string; utilization: number; resets_at?: string | null }>>;
}>;

const CACHE_TTL_MS: Readonly<Record<ClaudeCacheTtl, number>> = { '1h': 3_600_000, '5m': 300_000 };

function claudeModelId(input: ClaudeStatusPayload): string {
  return typeof input.model === 'string' ? input.model : input.model?.id ?? '';
}

function claudePromptTokens(input: ClaudeStatusPayload): number {
  const cw = input.context_window;
  return (
    (cw?.current_usage?.input_tokens ?? 0)
    + (cw?.current_usage?.cache_creation_input_tokens ?? 0)
    + (cw?.current_usage?.cache_read_input_tokens ?? 0)
    || (cw?.total_input_tokens ?? 0)
  );
}

/**
 * True when Claude Code sent no usage for this frame: after a resume, and after a compaction until
 * the next request. The panel then takes the context size and rebuild cost from the transcript.
 */
export function claudePayloadLacksUsage(input: ClaudeStatusPayload): boolean {
  const recache = input.prompt_cache?.recache_tokens_if_cold;
  return claudePromptTokens(input) <= 0 && !(typeof recache === 'number' && recache > 0);
}

function renderRebuildCost(modelId: string, tokens: number | null | undefined, ttl: ClaudeCacheTtl | null, approx: boolean): string {
  if (!isClaudeModelName(modelId) || !ttl || typeof tokens !== 'number' || tokens <= 0) return '';
  const cost = estimateTokenCost(modelId, ttl === '1h' ? { cacheWrite1hTokens: tokens } : { cacheWrite5mTokens: tokens });
  return `  ${paint('label', 'rebuild')} ${paint('cost', `${approx ? '≈' : ''}${formatUsd(cost.baseUsd)}`)}`;
}

function renderCacheTimer(expiresAtMs: number | null, ttl: ClaudeCacheTtl, warm: boolean, nowMs: number): string {
  const label = paint('label', 'cache');
  const leftMs = expiresAtMs !== null ? expiresAtMs - nowMs : 0;
  if (expiresAtMs === null || leftMs <= 0 || !warm) {
    return `${label} ${paint('dim', expiresAtMs === null ? 'cold' : 'expired')}`;
  }
  const urgent = leftMs < CACHE_TTL_MS[ttl] / 5;
  return `${label} ${paint(urgent ? 'warn' : 'value', formatDurationSpan(leftMs))}`;
}

function renderClaudeCacheSegment(input: ClaudeStatusPayload, nowMs: number): string {
  const cache = input.prompt_cache;
  if (!cache || cache.caching_observed === false) return '';
  const ttl: ClaudeCacheTtl = cache.ttl === '1h' ? '1h' : '5m';
  const expiresAtMs = typeof cache.expires_at === 'number' ? cache.expires_at * 1000 : null;
  return renderCacheTimer(expiresAtMs, ttl, cache.warm !== false, nowMs)
    + renderRebuildCost(claudeModelId(input), cache.recache_tokens_if_cold, ttl, false);
}

function renderTranscriptCacheSegment(input: ClaudeStatusPayload, state: ClaudeTranscriptCacheState, nowMs: number): string {
  const payloadTtl = input.prompt_cache?.ttl;
  const ttl = payloadTtl === '1h' || payloadTtl === '5m' ? payloadTtl : state.ttl;
  const rebuild = renderRebuildCost(claudeModelId(input), state.rebuildTokens, ttl, true);
  if (state.compacted) return `${paint('dim', 'compacted')}${rebuild}`;
  if (!ttl) return '';
  return renderCacheTimer(state.lastRequestAtMs + CACHE_TTL_MS[ttl], ttl, true, nowMs) + rebuild;
}

export function renderClaudePanel(
  input: ClaudeStatusPayload,
  options: Readonly<{
    quota?: ClaudePanelQuotaInput | null;
    spend: SpendView;
    git?: GitSummary | null;
    activity?: PanelActivitySummary | null;
    accountLabel?: string | null;
    columns?: number;
    now?: Date;
    /** Used only when the payload carries no usage (see claudePayloadLacksUsage). */
    transcriptCache?: ClaudeTranscriptCacheState | null;
  }>,
): string {
  const nowMs = (options.now ?? new Date()).getTime();
  const transcriptCache = claudePayloadLacksUsage(input) ? options.transcriptCache ?? null : null;
  const maxCols = Math.max(40, (options.columns ?? 100) - 4);
  const sessionUsd = typeof input.cost?.total_cost_usd === 'number' ? input.cost.total_cost_usd : options.spend.sessionUsd;
  const spendView: SpendView = { ...options.spend, sessionUsd };
  const rightMoney = renderMoneyRightColumn(spendView);
  const modelId = claudeModelId(input);
  const atAnthropic = !modelId || isClaudeModelName(modelId);

  const buildRows = (compact: boolean): Array<{ left: string; right?: string }> => {
    const cw = input.context_window;
    // Claude Code's percentage of a payload without usage is 0 or null; the bar then shows n/a.
    const ctxPct = !transcriptCache && typeof cw?.used_percentage === 'number' ? cw.used_percentage : null;
    const usedPromptTokens = transcriptCache ? transcriptCache.promptTokens : claudePromptTokens(input);
    const winSize = cw?.context_window_size ?? 0;
    const cacheRead = cw?.current_usage?.cache_read_input_tokens ?? 0;
    const promptCacheSeg = transcriptCache
      ? renderTranscriptCacheSegment(input, transcriptCache, nowMs)
      : renderClaudeCacheSegment(input, nowMs);
    const ctxExtras: string[] = [];
    if (winSize > 0 && usedPromptTokens > 0) {
      const approx = transcriptCache?.compacted ? '≈' : '';
      ctxExtras.push(`${paint('value', `${approx}${formatTokensCompact(usedPromptTokens)}`)}${paint('dim', `/${formatTokensCompact(winSize)}`)}`);
    }
    if (promptCacheSeg) {
      ctxExtras.push(promptCacheSeg);
    } else if (!compact && cacheRead > 0) {
      ctxExtras.push(`${paint('label', 'cache')} ${paint('value', formatTokensCompact(cacheRead))}`);
    }
    const ctxLeft = ctxExtras.length > 0
      ? `${barHead('Context', ctxPct, compact)} ${ctxExtras.join(paint('dim', ' · '))}`
      : barHead('Context', ctxPct, compact, false);
    if (!atAnthropic) return [{ left: ctxLeft }];

    const fh = options.quota?.five_hour;
    const fhResetMs = fh?.resets_at ? Date.parse(fh.resets_at) - nowMs : null;
    const fhLeft =
      `${barHead('5-hour', typeof fh?.utilization === 'number' ? fh.utilization : null, compact)} ${spendCol(spendView.fiveHourUsd)}`
      + formatResetCountdown(fhResetMs, compact);

    const sd = options.quota?.seven_day;
    const sdResetMs = sd?.resets_at ? Date.parse(sd.resets_at) - nowMs : null;
    const sdLeft =
      `${barHead('Weekly', typeof sd?.utilization === 'number' ? sd.utilization : null, compact)} ${spendCol(spendView.sevenDayUsd)}`
      + formatResetCountdown(sdResetMs, compact);

    const rows: Array<{ left: string; right?: string }> = [
      { left: ctxLeft, right: rightMoney.session },
      { left: fhLeft, right: rightMoney.month },
      { left: sdLeft, right: rightMoney.all },
    ];

    for (const scoped of options.quota?.scoped ?? []) {
      const sResetMs = scoped.resets_at ? Date.parse(scoped.resets_at) - nowMs : null;
      rows.push({
        left: `${barHead(shorten(scoped.name, 7), scoped.utilization, compact)}${formatResetCountdown(sResetMs, compact)}`,
      });
    }
    return rows;
  };

  const modelName = typeof input.model === 'string' ? input.model : input.model?.display_name ?? 'Claude';
  const effort = input.effort?.level;
  let identityParts = [
    `${paint('model', modelName, true)}${effort ? ` ${paint('value', effort)}` : ''}${input.thinking?.enabled === false ? paint('dim', ' (thinking off)') : ''}`,
  ];
  if (options.accountLabel) {
    identityParts.push(paint('account', options.accountLabel));
  }
  const cwd = input.workspace?.project_dir ?? input.workspace?.current_dir ?? input.cwd;
  const place = formatPlace(cwd, options.git);
  if (place) identityParts.push(place);
  const summaryLine = identityParts.join(paint('dim', ' · '));

  const wide = layoutTwoColumnRows(buildRows(false), maxCols) ?? layoutTwoColumnRows(buildRows(true), maxCols);
  let body: string;
  if (wide) {
    body = `${wide}\n${truncateVisible(summaryLine, maxCols)}`;
  } else {
    const singleCol = buildRows(true).map((r) => truncateVisible(r.left, maxCols)).join('\n');
    const moneyInline = [
      `${paint('label', 'session')} ${paint('cost', formatUsd(spendView.sessionUsd))}`,
      `${paint('label', 'month')} ${paint('cost', formatUsd(spendView.monthUsd))}`,
      `${paint('label', 'all')} ${paint('cost', formatUsd(spendView.allUsd))}`,
    ].join(paint('dim', ' · '));
    body = `${singleCol}\n${truncateVisible(summaryLine, maxCols)}${atAnthropic ? `\n${truncateVisible(moneyInline, maxCols)}` : ''}`;
  }

  const activityLine = renderActivityLine(options.activity, maxCols);
  return activityLine ? `${body}\n${activityLine}` : body;
}

// ---------------------------------------------------------------------------
// 2. Google Antigravity (`agy`) multi-line ANSI panel
// ---------------------------------------------------------------------------

export type AgyQuotaItem = Readonly<{
  remaining_fraction?: number;
  reset_time?: string;
  reset_in_seconds?: number;
  disabled?: boolean;
}>;

export type AgyStatusPayload = Readonly<{
  cwd?: string;
  workspace?: Readonly<{ current_dir?: string; project_dir?: string }>;
  conversation_id?: string;
  model?: Readonly<{ id?: string; display_name?: string; effort?: string }> | null;
  context_window?: Readonly<{
    total_input_tokens?: number;
    total_output_tokens?: number;
    context_window_size?: number;
    used_percentage?: number;
    current_usage?: Readonly<{
      input_tokens?: number;
      output_tokens?: number;
      cache_read_input_tokens?: number;
    }> | null;
  }> | null;
  quota?: Readonly<Record<string, AgyQuotaItem>> | null;
  agent_state?: string;
  cycle_mode?: string;
  plan_tier?: string;
  email?: string;
  task_count?: number;
  tool_confirmation_pending?: boolean;
  subagents?: ReadonlyArray<Readonly<{ name?: string; role?: string; status?: string }>>;
  cost?: Readonly<{ total_usd?: number }> | null;
  terminal_width?: number;
}>;

function readAgyBucket(quota: Readonly<Record<string, AgyQuotaItem>> | null | undefined, key: string, nowMs: number): Readonly<{
  usedPct: number;
  resetMs: number | null;
}> | null {
  const item = quota?.[key];
  if (!item || item.disabled === true || typeof item.remaining_fraction !== 'number') return null;
  const rem = clamp(item.remaining_fraction, 0, 1);
  const usedPct = (1 - rem) * 100;
  let resetMs: number | null = null;
  if (rem < 1) {
    if (typeof item.reset_in_seconds === 'number' && item.reset_in_seconds > 0) {
      resetMs = item.reset_in_seconds * 1000;
    } else if (typeof item.reset_time === 'string' && item.reset_time) {
      const parsed = Date.parse(item.reset_time);
      if (Number.isFinite(parsed) && parsed > nowMs) {
        resetMs = parsed - nowMs;
      }
    }
  }
  return { usedPct, resetMs };
}

function cleanAgyModelLabel(displayName: string, effort?: string): string {
  // Strip trailing "(High)" when effort is shown explicitly right next to it
  const stripped = effort ? displayName.replace(/\s*\((?:low|medium|high|xhigh|max)\)\s*$/i, '').trim() : displayName.trim();
  return stripped || displayName;
}

export function renderAgyPanel(
  input: AgyStatusPayload,
  options: Readonly<{
    spend: SpendView;
    git?: GitSummary | null;
    columns?: number;
    now?: Date;
  }>,
): string {
  const nowMs = (options.now ?? new Date()).getTime();
  const rawWidth = options.columns ?? input.terminal_width ?? 100;
  const maxCols = Math.max(40, rawWidth - 4);
  const sessionUsd = typeof input.cost?.total_usd === 'number' && input.cost.total_usd > 0
    ? input.cost.total_usd
    : options.spend.sessionUsd;
  const spendView: SpendView = { ...options.spend, sessionUsd };
  const rightMoney = renderMoneyRightColumn(spendView);

  const cw = input.context_window;
  const ctxPct = typeof cw?.used_percentage === 'number' ? cw.used_percentage : null;
  const usedPromptTokens =
    (cw?.current_usage?.input_tokens ?? 0) + (cw?.current_usage?.cache_read_input_tokens ?? 0)
    || (cw?.total_input_tokens ?? 0);
  const winSize = cw?.context_window_size ?? 0;
  const cacheRead = cw?.current_usage?.cache_read_input_tokens ?? 0;

  const gem5h = readAgyBucket(input.quota, 'gemini-5h', nowMs);
  const gem7d = readAgyBucket(input.quota, 'gemini-weekly', nowMs);
  const tp5h = readAgyBucket(input.quota, '3p-5h', nowMs);
  const tp7d = readAgyBucket(input.quota, '3p-weekly', nowMs);

  const buildRows = (compact: boolean) => {
    const ctxExtras: string[] = [];
    if (winSize > 0 && usedPromptTokens > 0) {
      ctxExtras.push(`${paint('value', formatTokensCompact(usedPromptTokens))}${paint('dim', `/${formatTokensCompact(winSize)}`)}`);
    }
    if (!compact && cacheRead > 0) {
      ctxExtras.push(`${paint('label', 'cache')} ${paint('value', formatTokensCompact(cacheRead))}`);
    }
    const ctxLeft = ctxExtras.length > 0
      ? `${barHead('Context', ctxPct, compact)} ${ctxExtras.join(paint('dim', ' · '))}`
      : barHead('Context', ctxPct, compact, false);

    const g5Left =
      `${barHead('Gem 5h', gem5h?.usedPct ?? null, compact)} ${spendCol(spendView.fiveHourUsd)}`
      + formatResetCountdown(gem5h?.resetMs ?? null, compact);

    const g7Left =
      `${barHead('Gem 7d', gem7d?.usedPct ?? null, compact)} ${spendCol(spendView.sevenDayUsd)}`
      + formatResetCountdown(gem7d?.resetMs ?? null, compact);

    const rows: Array<{ left: string; right?: string }> = [
      { left: ctxLeft, right: rightMoney.session },
      { left: g5Left, right: rightMoney.month },
      { left: g7Left, right: rightMoney.all },
    ];

    if (tp5h || tp7d) {
      const tpUsed = (tp5h?.usedPct ?? 0) > 0 || (tp7d?.usedPct ?? 0) > 0;
      if (tpUsed) {
        if (tp5h) {
          rows.push({ left: `${barHead('3P 5h', tp5h.usedPct, compact)}${formatResetCountdown(tp5h.resetMs, compact)}` });
        }
        if (tp7d) {
          rows.push({ left: `${barHead('3P 7d', tp7d.usedPct, compact)}${formatResetCountdown(tp7d.resetMs, compact)}` });
        }
      } else {
        rows.push({
          left: `${barHead('3P', 0, compact)} ${paint('dim', '5h & 7d untouched')}`,
        });
      }
    }
    return rows;
  };

  const rawModel = input.model?.display_name ?? input.model?.id ?? 'Gemini';
  const effort = input.model?.effort;
  const modelClean = cleanAgyModelLabel(rawModel, effort);
  const idParts: string[] = [
    `${paint('model', modelClean, true)}${effort ? ` ${paint('value', effort)}` : ''}`,
  ];
  if (input.cycle_mode) {
    idParts.push(paint('dim', input.cycle_mode));
  }
  if (input.email) {
    idParts.push(paint('account', input.email));
  } else if (input.plan_tier) {
    idParts.push(paint('account', input.plan_tier));
  }
  const cwd = input.workspace?.project_dir ?? input.workspace?.current_dir ?? input.cwd;
  const place = formatPlace(cwd, options.git);
  if (place) idParts.push(place);
  const summaryLine = idParts.join(paint('dim', ' · '));

  const runningSubagents = (input.subagents ?? []).filter((s) => s.status === 'running');
  const activitySummary: PanelActivitySummary | null =
    input.tool_confirmation_pending || (input.task_count ?? 0) > 0 || runningSubagents.length > 0
      ? {
          tools: input.tool_confirmation_pending
            ? [{ name: 'Waiting for approval' }]
            : (input.task_count ?? 0) > 0
              ? [{ name: `${input.task_count} background task${(input.task_count ?? 0) > 1 ? 's' : ''}` }]
              : [],
          agents: runningSubagents.map((s) => ({
            label: s.role || s.name || 'subagent',
          })),
        }
      : null;

  const wide = layoutTwoColumnRows(buildRows(false), maxCols) ?? layoutTwoColumnRows(buildRows(true), maxCols);
  let body: string;
  if (wide) {
    body = `${wide}\n${truncateVisible(summaryLine, maxCols)}`;
  } else {
    const singleCol = buildRows(true).map((r) => truncateVisible(r.left, maxCols)).join('\n');
    const moneyInline = [
      `${paint('label', 'session')} ${paint('cost', formatUsd(spendView.sessionUsd))}`,
      `${paint('label', 'month')} ${paint('cost', formatUsd(spendView.monthUsd))}`,
      `${paint('label', 'all')} ${paint('cost', formatUsd(spendView.allUsd))}`,
    ].join(paint('dim', ' · '));
    body = `${singleCol}\n${truncateVisible(summaryLine, maxCols)}\n${truncateVisible(moneyInline, maxCols)}`;
  }

  const act = renderActivityLine(activitySummary, maxCols);
  return act ? `${body}\n${act}` : body;
}

// ---------------------------------------------------------------------------
// 3. OpenAI Codex single-row UiTree (Codex 0.172+ custom status_line_provider)
// ---------------------------------------------------------------------------

export type CodexRateLimitWindow = Readonly<{
  used_percent?: number;
  window_minutes?: number | null;
  resets_at?: number | null;
}>;

export type CodexStatusPayload = Readonly<{
  account?: Readonly<{
    rate_limits?: ReadonlyArray<Readonly<{
      limit_id?: string;
      limit_name?: string | null;
      primary_limit?: CodexRateLimitWindow | null;
      secondary_limit?: CodexRateLimitWindow | null;
    }>>;
  }>;
  thread?: Readonly<{
    id?: string;
    agent?: Readonly<{ state?: string }>;
    model?: Readonly<{
      display_name?: string;
      id?: string;
      reasoning_level?: string;
      service_tier?: string;
    }>;
    workspace?: Readonly<{ cwd?: string }>;
    usage?: Readonly<{
      context?: Readonly<{
        context_window_size?: number;
        used_tokens?: number;
        used_percentage?: number;
      }>;
      total?: Readonly<{
        total_input_tokens?: number;
        cache_read_input_tokens?: number;
        cache_write_input_tokens?: number;
        other_input_tokens?: number;
        output_tokens?: number;
      }>;
      cost?: Readonly<{ total_cost_usd?: number }>;
    }>;
  }>;
}>;

function uiText(text: string, color: string, bold = false): CodexUiElement {
  return {
    type: 'text',
    props: { color, ...(bold ? { weight: 'bold' as const } : {}) },
    children: [text],
  };
}

function uiBarNodes(label: string, usedPct: number, barWidth = 6): CodexUiElement[] {
  const clamped = clamp(usedPct, 0, 100);
  let filled = Math.floor((clamped * barWidth) / 100);
  if (clamped > 0 && filled === 0) filled = 1;
  const barColor = rgbToHex(usageRgb(clamped / 100));
  const trackColor = rgbToHex(PALETTE.track);
  const barSegments: CodexUiElement[] = [];
  if (filled > 0) barSegments.push(uiText('━'.repeat(filled), barColor));
  if (barWidth - filled > 0) barSegments.push(uiText('─'.repeat(barWidth - filled), trackColor));
  const barNode: CodexUiElement = barSegments.length === 1
    ? barSegments[0]!
    : { type: 'row', props: { gap: 0, wrap: 'nowrap' }, children: barSegments };
  return [
    uiText(label, rgbToHex(PALETTE.label)),
    barNode,
    uiText(`${normalizeDisplayPercent(clamped)}%`, barColor, true),
  ];
}

export function renderCodexUiTree(
  state: CodexStatusPayload,
  options: Readonly<{
    spend: SpendView;
    git?: GitSummary | null;
    now?: Date;
  }>,
): CodexUiElement {
  const nowMs = (options.now ?? new Date()).getTime();
  const thread = state.thread;
  const modelName = thread?.model?.display_name ?? thread?.model?.id ?? 'Codex';
  const modelId = thread?.model?.id ?? modelName;
  const effort = thread?.model?.reasoning_level;
  const fast = thread?.model?.service_tier === 'fast';

  // Compute live session USD from reported cost or live token usage
  let sessionUsd = options.spend.sessionUsd;
  if (typeof thread?.usage?.cost?.total_cost_usd === 'number' && thread.usage.cost.total_cost_usd > 0) {
    sessionUsd = thread.usage.cost.total_cost_usd;
  } else if (thread?.usage?.total) {
    const tot = thread.usage.total;
    const uncached =
      typeof tot.other_input_tokens === 'number'
        ? tot.other_input_tokens
        : Math.max(0, (tot.total_input_tokens ?? 0) - (tot.cache_read_input_tokens ?? 0) - (tot.cache_write_input_tokens ?? 0));
    const est = estimateTokenCost(modelId, {
      inputTokens: uncached,
      cacheReadTokens: tot.cache_read_input_tokens ?? 0,
      cacheWrite5mTokens: tot.cache_write_input_tokens ?? 0,
      outputTokens: tot.output_tokens ?? 0,
      fastMode: fast,
    }).totalUsd;
    if (est > sessionUsd) sessionUsd = est;
  }

  const ctx = thread?.usage?.context;
  const ctxPct =
    typeof ctx?.used_percentage === 'number'
      ? ctx.used_percentage
      : ctx?.used_tokens && ctx?.context_window_size
        ? (ctx.used_tokens / ctx.context_window_size) * 100
        : 0;

  const rl = state.account?.rate_limits?.[0];
  const primary = rl?.primary_limit;
  const secondary = rl?.secondary_limit;

  const sep = () => uiText('·', rgbToHex(PALETTE.dim));
  const children: CodexUiElement[] = [];

  // 1. Context bar
  children.push(...uiBarNodes('Ctx', ctxPct, 6));
  if (ctx?.used_tokens && ctx?.context_window_size) {
    children.push(uiText(`${formatTokensCompact(ctx.used_tokens)}/${formatTokensCompact(ctx.context_window_size)}`, rgbToHex(PALETTE.dim)));
  }

  // 2. 5h & 7d quota bars (subscription) or spend windows (API/custom provider)
  if (typeof primary?.used_percent === 'number') {
    children.push(sep(), ...uiBarNodes('5h', primary.used_percent, 5));
    children.push(uiText(formatUsd(options.spend.fiveHourUsd), rgbToHex(PALETTE.cost)));
    if (typeof primary.resets_at === 'number' && primary.resets_at * 1000 > nowMs) {
      children.push(uiText(`(${formatCompactSpan(primary.resets_at * 1000 - nowMs)})`, rgbToHex(PALETTE.dim)));
    }
  } else {
    children.push(
      sep(),
      uiText('5h', rgbToHex(PALETTE.label)),
      uiText(formatUsd(options.spend.fiveHourUsd), rgbToHex(PALETTE.cost), true),
    );
  }

  if (typeof secondary?.used_percent === 'number') {
    children.push(sep(), ...uiBarNodes('7d', secondary.used_percent, 5));
    children.push(uiText(formatUsd(options.spend.sevenDayUsd), rgbToHex(PALETTE.cost)));
    if (typeof secondary.resets_at === 'number' && secondary.resets_at * 1000 > nowMs) {
      children.push(uiText(`(${formatCompactSpan(secondary.resets_at * 1000 - nowMs)})`, rgbToHex(PALETTE.dim)));
    }
  } else {
    children.push(
      sep(),
      uiText('7d', rgbToHex(PALETTE.label)),
      uiText(formatUsd(options.spend.sevenDayUsd), rgbToHex(PALETTE.cost), true),
    );
  }

  // 3. Session, Month & All-time spend
  children.push(
    sep(),
    uiText('S', rgbToHex(PALETTE.label)),
    uiText(formatUsd(sessionUsd), rgbToHex(PALETTE.cost), true),
    uiText('M', rgbToHex(PALETTE.label)),
    uiText(formatUsd(options.spend.monthUsd), rgbToHex(PALETTE.cost), true),
    uiText('all', rgbToHex(PALETTE.label)),
    uiText(formatUsd(options.spend.allUsd), rgbToHex(PALETTE.cost), true),
  );

  // 4. Model + effort + folder + branch
  children.push(
    sep(),
    uiText(`${modelName}${effort ? ` ${effort}` : ''}${fast ? ' ⚡' : ''}`, rgbToHex(PALETTE.model), true),
  );

  const folder = (thread?.workspace?.cwd ?? '').split('/').filter(Boolean).at(-1) ?? '';
  if (folder) {
    children.push(sep(), uiText(folder, rgbToHex(PALETTE.project)));
    if (options.git?.branch) {
      children.push(uiText(`⎇ ${options.git.branch}${options.git.dirty ? '*' : ''}`, rgbToHex(PALETTE.branch)));
    }
  }

  return {
    type: 'row',
    props: { gap: 1, wrap: 'nowrap' },
    children,
  };
}
