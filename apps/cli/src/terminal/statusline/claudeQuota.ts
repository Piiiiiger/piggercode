import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import { expandHomeDirPath } from '@piggercode/cli-common/expandHomeDirPath';

import { defaultStatuslineCacheDir } from './transcriptSpend';

export type ClaudeWindowReading = Readonly<{
  utilization: number;
  resetsAt: string | null;
  asOfMs?: number;
}>;

export type ClaudeScopedLimitReading = Readonly<{
  name: string;
  utilization: number;
  resetsAt: string | null;
}>;

export type ClaudeQuotaState = Readonly<{
  fiveHour: ClaudeWindowReading | null;
  sevenDay: ClaudeWindowReading | null;
  scoped: readonly ClaudeScopedLimitReading[];
}>;

type PersistedClaudeQuotaCache = {
  fetchedAt: number;
  okAt?: number;
  tokenHash: string;
  rawQuota: Record<string, unknown>;
};

const QUOTA_TTL_MS = 60_000;
const QUOTA_STALE_MAX_MS = 10 * 60_000;
const LOCK_TTL_MS = 30_000;
const CLAUDE_OAUTH_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const CLAUDE_OAUTH_BETA_HEADER = 'oauth-2025-04-20';

function readClaudeOauthAccessToken(claudeConfigDir: string): string | null {
  try {
    const raw = readFileSync(join(claudeConfigDir, '.credentials.json'), 'utf8');
    const parsed = JSON.parse(raw) as { claudeAiOauth?: { accessToken?: unknown } };
    const token = parsed.claudeAiOauth?.accessToken;
    return typeof token === 'string' && token.trim() ? token.trim() : null;
  } catch {
    return null;
  }
}

function tokenFingerprint(token: string): string {
  return createHash('sha256').update(token).digest('hex').slice(0, 16);
}

function parsePercent(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  // Claude's statusline rate_limits can pass 0..1 or 0..100 depending on field; OAuth endpoint returns 0..100 utilization.
  return Math.max(0, Math.min(100, value));
}

function parseLiveRateLimitsFromStatus(rateLimits: unknown, nowMs: number): Partial<ClaudeQuotaState> {
  if (!rateLimits || typeof rateLimits !== 'object') return {};
  const record = rateLimits as Record<string, unknown>;
  const readWindow = (key: string): ClaudeWindowReading | null => {
    const w = record[key] as Record<string, unknown> | undefined;
    if (!w || typeof w !== 'object') return null;
    const rawPct =
      typeof w.utilization === 'number'
        ? w.utilization
        : typeof w.used_percentage === 'number'
          ? w.used_percentage
          : typeof w.remaining_fraction === 'number'
            ? (1 - w.remaining_fraction) * 100
            : null;
    const pct = parsePercent(rawPct);
    if (pct === null) return null;
    const resetsAt =
      typeof w.resets_at === 'string'
        ? w.resets_at
        : typeof w.resets_at === 'number'
          ? new Date(w.resets_at * 1000).toISOString()
          : null;
    return { utilization: pct, resetsAt, asOfMs: nowMs };
  };

  return {
    fiveHour: readWindow('five_hour') ?? readWindow('5h') ?? undefined,
    sevenDay: readWindow('seven_day') ?? readWindow('7d') ?? undefined,
  };
}

function parseOauthUsagePayload(raw: Record<string, unknown>, asOfMs: number): ClaudeQuotaState {
  const readWindow = (key: string): ClaudeWindowReading | null => {
    const w = raw[key] as Record<string, unknown> | undefined;
    if (!w || typeof w !== 'object') return null;
    const pct = parsePercent(w.utilization);
    if (pct === null) return null;
    const resetsAt = typeof w.resets_at === 'string' ? w.resets_at : null;
    return { utilization: pct, resetsAt, asOfMs };
  };

  const scoped: ClaudeScopedLimitReading[] = [];
  if (Array.isArray(raw.limits)) {
    for (const item of raw.limits as Array<Record<string, unknown>>) {
      const scope = item?.scope as Record<string, unknown> | undefined;
      const model = scope?.model as Record<string, unknown> | undefined;
      const name = typeof model?.display_name === 'string' ? model.display_name : '';
      const pct = parsePercent(item?.percent);
      if (item?.kind === 'weekly_scoped' && name && pct !== null && pct > 0) {
        scoped.push({
          name,
          utilization: pct,
          resetsAt: typeof item.resets_at === 'string' ? item.resets_at : null,
        });
      }
    }
  }
  // Also support seven_day_opus / seven_day_sonnet style keys if returned
  for (const [k, label] of [['seven_day_fable', 'Fable'], ['seven_day_opus', 'Opus']] as const) {
    const w = readWindow(k);
    if (w && w.utilization > 0 && !scoped.some((s) => s.name.toLowerCase() === label.toLowerCase())) {
      scoped.push({ name: label, utilization: w.utilization, resetsAt: w.resetsAt });
    }
  }

  return {
    fiveHour: readWindow('five_hour'),
    sevenDay: readWindow('seven_day'),
    scoped,
  };
}

export async function refreshClaudeQuotaCacheFile(params: Readonly<{
  claudeConfigDir: string;
  cacheDir?: string;
}>): Promise<void> {
  const token = readClaudeOauthAccessToken(params.claudeConfigDir);
  if (!token) return;
  const fp = tokenFingerprint(token);
  const dir = params.cacheDir ?? defaultStatuslineCacheDir();
  const cachePath = join(dir, `claude-quota-${fp}.json`);
  const lockPath = `${cachePath}.lock`;
  const lockToken = randomUUID();

  const tryAcquire = (): boolean => {
    try {
      mkdirSync(dir, { recursive: true });
    } catch {
      return false;
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const fd = openSync(lockPath, 'wx', 0o600);
        try {
          writeFileSync(fd, `${lockToken}\n`, 'utf8');
        } finally {
          closeSync(fd);
        }
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') return false;
        try {
          if (Date.now() - statSync(lockPath).mtimeMs < LOCK_TTL_MS) return false;
          rmSync(lockPath, { force: true });
        } catch {
          // Concurrent removal; retry once.
        }
      }
    }
    return false;
  };

  const ownsLock = (): boolean => {
    try {
      return readFileSync(lockPath, 'utf8').trim() === lockToken;
    } catch {
      return false;
    }
  };

  if (!tryAcquire()) return;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6_000);
  timer.unref?.();
  const tmp = `${cachePath}.${process.pid}.tmp`;
  try {
    const response = await fetch(CLAUDE_OAUTH_USAGE_URL, {
      headers: {
        Authorization: `Bearer ${token}`,
        'anthropic-beta': CLAUDE_OAUTH_BETA_HEADER,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    if (!response.ok) return;
    const rawQuota = (await response.json()) as Record<string, unknown>;
    if (!ownsLock()) return;
    const nowMs = Date.now();
    const next: PersistedClaudeQuotaCache = {
      fetchedAt: nowMs,
      okAt: nowMs,
      tokenHash: fp,
      rawQuota,
    };
    writeFileSync(tmp, JSON.stringify(next), 'utf8');
    renameSync(tmp, cachePath);
  } catch {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // Ignore cleanup error.
    }
  } finally {
    clearTimeout(timer);
    if (ownsLock()) {
      try {
        rmSync(lockPath, { force: true });
      } catch {
        // Ignore cleanup error.
      }
    }
  }
}

export function resolveClaudeQuotaNonBlocking(params: Readonly<{
  claudeConfigDir?: string;
  liveRateLimits?: unknown;
  cacheDir?: string;
  entrypointScriptPath?: string;
  nowMs?: number;
}>): ClaudeQuotaState | null {
  const nowMs = params.nowMs ?? Date.now();
  const rawEnvClaudeDir = process.env.CLAUDE_CONFIG_DIR?.trim();
  const configDir = params.claudeConfigDir ?? ((rawEnvClaudeDir ? expandHomeDirPath(rawEnvClaudeDir, process.env) : '') || join(homedir(), '.claude'));
  const live = parseLiveRateLimitsFromStatus(params.liveRateLimits, nowMs);
  const token = readClaudeOauthAccessToken(configDir);

  let cachedState: ClaudeQuotaState | null = null;
  let shouldSpawnRefresh = false;

  if (token) {
    const fp = tokenFingerprint(token);
    const dir = params.cacheDir ?? defaultStatuslineCacheDir();
    const cachePath = join(dir, `claude-quota-${fp}.json`);
    const lockPath = `${cachePath}.lock`;
    try {
      const parsed = JSON.parse(readFileSync(cachePath, 'utf8')) as PersistedClaudeQuotaCache;
      if (parsed.tokenHash === fp && parsed.okAt && nowMs - parsed.okAt <= QUOTA_STALE_MAX_MS) {
        cachedState = parseOauthUsagePayload(parsed.rawQuota, parsed.okAt);
      }
      if (!parsed.fetchedAt || nowMs - parsed.fetchedAt >= QUOTA_TTL_MS) {
        shouldSpawnRefresh = true;
      }
    } catch {
      shouldSpawnRefresh = true;
    }
    if (shouldSpawnRefresh) {
      try {
        if (existsSync(lockPath) && nowMs - statSync(lockPath).mtimeMs < LOCK_TTL_MS) {
          shouldSpawnRefresh = false;
        }
      } catch {
        // Proceed if lock disappeared mid-check.
      }
    }
  }

  if (shouldSpawnRefresh && params.entrypointScriptPath) {
    try {
      const candidateTmp = tmpdir();
      const safeCwd = existsSync(candidateTmp) ? candidateTmp : (process.platform === 'win32' ? homedir() : '/');
      const execArgv = process.execArgv.length > 0 ? process.execArgv : ['--no-warnings', '--no-deprecation'];
      const invokedScript = process.argv[1] ?? '';
      const spawnArgs = existsSync(params.entrypointScriptPath)
        ? [...execArgv, params.entrypointScriptPath, '__refresh-claude-quota', configDir]
        : invokedScript.endsWith('statusline.mjs') && existsSync(invokedScript)
          ? [...execArgv, invokedScript, '__refresh-claude-quota', configDir]
          : ['statusline', '__refresh-claude-quota', configDir];
      const child = spawn(
        process.execPath,
        spawnArgs,
        {
          cwd: safeCwd,
          detached: true,
          stdio: 'ignore',
        },
      );
      child.on('error', () => {
        // Prevent unhandled spawn error events when TMPDIR or runtime disappears.
      });
      child.unref();
    } catch {
      // Ignore background refresh spawn failure.
    }
  }

  if (!cachedState && !live.fiveHour && !live.sevenDay) {
    return null;
  }

  return {
    fiveHour: cachedState?.fiveHour ?? live.fiveHour ?? null,
    sevenDay: cachedState?.sevenDay ?? live.sevenDay ?? null,
    scoped: cachedState?.scoped ?? [],
  };
}
