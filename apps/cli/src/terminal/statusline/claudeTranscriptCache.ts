import { scanFileLinesBackward, scanFileLinesForward } from './transcriptLines';

export type ClaudeUsageTokens = Readonly<{
  input: number;
  output: number;
  cacheRead: number;
  /** All cache writes, whether or not the transcript splits them by TTL. */
  cacheWrite: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  fast: boolean;
}>;

export type ClaudeCacheTtl = '1h' | '5m';

/**
 * What the transcript says about the prompt cache when Claude Code sends no usage: after a resume,
 * and after a compaction until the next request.
 */
export type ClaudeTranscriptCacheState = Readonly<{
  /** Prompt tokens of the next request: the last request's, or after a compaction an estimate. */
  promptTokens: number;
  /** Tokens the next request writes to the cache when the cache is cold. */
  rebuildTokens: number;
  /** TTL of the session's most recent cache write; null when that write doesn't tell. */
  ttl: ClaudeCacheTtl | null;
  /** When the last request ran: the cache it read or wrote expires one TTL later. */
  lastRequestAtMs: number;
  /** A compaction came after the last request, so the next request builds a new cache. */
  compacted: boolean;
}>;

const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0);

/** Reads the `usage` object Claude Code stores with each assistant message. */
export function readClaudeUsageTokens(usage: unknown): ClaudeUsageTokens | null {
  if (!usage || typeof usage !== 'object') return null;
  const u = usage as Record<string, unknown>;
  const split = (u.cache_creation && typeof u.cache_creation === 'object' ? u.cache_creation : {}) as Record<string, unknown>;
  return {
    input: count(u.input_tokens),
    output: count(u.output_tokens),
    cacheRead: count(u.cache_read_input_tokens),
    cacheWrite: count(u.cache_creation_input_tokens),
    cacheWrite5m: count(split.ephemeral_5m_input_tokens),
    cacheWrite1h: count(split.ephemeral_1h_input_tokens),
    fast: u.speed === 'fast',
  };
}

type MainRequest = Readonly<{ usage: ClaudeUsageTokens; atMs: number }>;

const promptTokensOf = (u: ClaudeUsageTokens) => u.input + u.cacheWrite + u.cacheRead;

function parseMainRequest(line: string): MainRequest | null {
  if (!line.includes('"assistant"')) return null;
  let entry: Record<string, unknown>;
  try {
    entry = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (entry.type !== 'assistant' || entry.isSidechain === true) return null;
  const usage = readClaudeUsageTokens((entry.message as Record<string, unknown> | undefined)?.usage);
  // Synthetic and API-error messages carry all-zero usage: no request reached the cache.
  if (!usage || promptTokensOf(usage) <= 0) return null;
  const atMs = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : Number.NaN;
  return Number.isFinite(atMs) ? { usage, atMs } : null;
}

/** Returns the boundary's postTokens (null when it has none), or undefined for any other line. */
function parseCompactBoundary(line: string): number | null | undefined {
  if (!line.includes('"compact_boundary"')) return undefined;
  let entry: Record<string, unknown>;
  try {
    entry = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  if (entry.type !== 'system' || entry.subtype !== 'compact_boundary' || entry.isSidechain === true) return undefined;
  const post = (entry.compactMetadata as Record<string, unknown> | undefined)?.postTokens;
  return typeof post === 'number' && Number.isFinite(post) && post >= 0 ? post : null;
}

/**
 * The TTL of a cache write. Claude Code uses one TTL for a whole session (all but 8 of 124,655 local
 * writes were 1h, and those 8 sessions went straight back to 1h), so the most recent write stands
 * for the cache being rebuilt. A write split across both TTLs, or not split at all, doesn't tell.
 */
function writeTtl(u: ClaudeUsageTokens): ClaudeCacheTtl | null {
  if (u.cacheWrite1h > 0 && u.cacheWrite5m === 0) return '1h';
  if (u.cacheWrite5m > 0 && u.cacheWrite1h === 0) return '5m';
  return null;
}

export function readClaudeTranscriptCacheState(transcriptPath: string): ClaudeTranscriptCacheState | null {
  const found: { last?: MainRequest; postTokens?: number | null; ttl: ClaudeCacheTtl | null } = { ttl: null };
  scanFileLinesBackward(transcriptPath, (line) => {
    if (!found.last && found.postTokens === undefined) {
      const boundary = parseCompactBoundary(line);
      if (boundary !== undefined) {
        found.postTokens = boundary;
        return false;
      }
    }
    const request = parseMainRequest(line);
    if (!request) return false;
    found.last ??= request;
    // A request that neither read nor wrote the cache ran with caching off: no TTL to find.
    if (request.usage.cacheWrite + request.usage.cacheRead <= 0) return true;
    if (request.usage.cacheWrite <= 0) return false;
    found.ttl = writeTtl(request.usage);
    return true;
  });

  const { last, postTokens, ttl } = found;
  if (!last) return null;
  if (postTokens === undefined) {
    return {
      promptTokens: promptTokensOf(last.usage),
      rebuildTokens: last.usage.cacheWrite + last.usage.cacheRead,
      ttl,
      lastRequestAtMs: last.atMs,
      compacted: false,
    };
  }
  if (postTokens === null) return null;

  // After a compaction the next request sends the summary (postTokens) plus what every request
  // sends: system prompt, tools and the first message. The session's first request measures that;
  // across 38 local compactions this estimate was 12% low on average (28% low to 9% high).
  const head: { first?: MainRequest } = {};
  scanFileLinesForward(transcriptPath, (line) => {
    head.first = parseMainRequest(line) ?? undefined;
    return head.first !== undefined;
  });
  const base = head.first ?? last;
  return {
    promptTokens: postTokens + promptTokensOf(base.usage),
    rebuildTokens: postTokens + base.usage.cacheWrite + base.usage.cacheRead,
    ttl,
    lastRequestAtMs: last.atMs,
    compacted: true,
  };
}
