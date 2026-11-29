import { spawnSync } from 'node:child_process';
import { closeSync, openSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readClaudeTranscriptActivity } from './claudeActivity';
import { refreshClaudeQuotaCacheFile, resolveClaudeQuotaNonBlocking } from './claudeQuota';
import { runCodexStatuslineMcpStdioServer } from './codexMcpServer';
import { readGitSummary } from './gitInfo';
import { type AgyStatusPayload, type ClaudeStatusPayload, renderAgyPanel, renderClaudePanel } from './renderPanel';
import { scanProviderSpend, spendSinceTimestamp } from './transcriptSpend';

const FIVE_HOURS_MS = 5 * 3_600_000;
const SEVEN_DAYS_MS = 7 * 24 * 3_600_000;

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

  // Try /dev/tty directly when invoked by a TUI with stdout piped.
  if (process.platform !== 'win32') {
    let fd: number | null = null;
    try {
      fd = openSync('/dev/tty', 'r');
      const stty = spawnSync('stty', ['size'], {
        encoding: 'utf8',
        stdio: [fd, 'pipe', 'ignore'],
        timeout: 150,
      });
      if (!stty.error && stty.status === 0) {
        const cols = readPositiveInt(stty.stdout.trim().split(/\s+/).at(-1));
        if (cols) return cols;
      }
    } catch {
      // Fall through to tmux check.
    } finally {
      if (fd !== null) {
        try {
          closeSync(fd);
        } catch {
          // Ignore close error.
        }
      }
    }
  }

  // Inside a PiggerCode tmux pane, ask tmux for the active pane width.
  if (process.env.TMUX && process.env.TMUX_PANE) {
    try {
      const res = spawnSync('tmux', ['display-message', '-p', '-t', process.env.TMUX_PANE, '#{pane_width}'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 150,
      });
      if (!res.error && res.status === 0) {
        const cols = readPositiveInt(res.stdout.trim());
        if (cols) return cols;
      }
    } catch {
      // Fall back to default width.
    }
  }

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
  const cfg = env.CLAUDE_CONFIG_DIR?.trim();
  if (cfg && cfg !== join(homedir(), '.claude')) {
    return cfg.split('/').filter(Boolean).at(-2) ?? null;
  }
  return null;
}

function windowStartFromResetIso(resetsAt: string | null | undefined, lengthMs: number, nowMs: number): number | null {
  if (!resetsAt) return null;
  const parsed = Date.parse(resetsAt);
  if (!Number.isFinite(parsed)) return null;
  return parsed <= nowMs ? parsed : parsed - lengthMs;
}

export async function runCliStatuslineEntrypoint(argv: readonly string[]): Promise<void> {
  const mode = argv[0]?.trim() ?? '';
  const selfScriptPath = fileURLToPath(import.meta.url);

  if (mode === '__refresh-claude-quota') {
    const claudeConfigDir = argv[1]?.trim() || process.env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), '.claude');
    await refreshClaudeQuotaCacheFile({ claudeConfigDir });
    return;
  }

  if (mode === 'codex') {
    await runCodexStatuslineMcpStdioServer();
    return;
  }

  if (mode === 'claude') {
    const raw = await readStdinText();
    if (!raw.trim()) return;
    let payload: ClaudeStatusPayload & Record<string, unknown>;
    try {
      payload = JSON.parse(raw) as ClaudeStatusPayload & Record<string, unknown>;
    } catch {
      return;
    }
    const now = new Date();
    const nowMs = now.getTime();
    const quota = resolveClaudeQuotaNonBlocking({
      liveRateLimits: payload.rate_limits,
      entrypointScriptPath: selfScriptPath,
      nowMs,
    });
    const fiveHourStart = windowStartFromResetIso(quota?.fiveHour?.resetsAt, FIVE_HOURS_MS, nowMs);
    const sevenDayStart = windowStartFromResetIso(quota?.sevenDay?.resetsAt, SEVEN_DAYS_MS, nowMs);
    const sessionId = typeof payload.session_id === 'string' ? payload.session_id : '';
    const spendSnap = scanProviderSpend({
      provider: 'claude',
      now,
      fiveHourWindowStartMs: fiveHourStart,
      sevenDayWindowStartMs: sevenDayStart,
      priorityConversationId: sessionId || null,
      budgetMs: 2_500,
    });
    const transcriptPath = typeof payload.transcript_path === 'string' ? payload.transcript_path : null;
    const cwd = payload.workspace?.project_dir ?? payload.workspace?.current_dir ?? payload.cwd ?? process.cwd();
    const output = renderClaudePanel(payload, {
      quota: quota
        ? {
            ...(quota.fiveHour ? { five_hour: { utilization: quota.fiveHour.utilization, resets_at: quota.fiveHour.resetsAt } } : {}),
            ...(quota.sevenDay ? { seven_day: { utilization: quota.sevenDay.utilization, resets_at: quota.sevenDay.resetsAt } } : {}),
            scoped: quota.scoped,
          }
        : null,
      spend: {
        fiveHourUsd: fiveHourStart !== null ? spendSinceTimestamp(spendSnap.recentMinutesUsd, fiveHourStart) : spendSnap.fiveHourUsd,
        sevenDayUsd: sevenDayStart !== null ? spendSinceTimestamp(spendSnap.recentMinutesUsd, sevenDayStart) : spendSnap.sevenDayUsd,
        monthUsd: spendSnap.monthUsd,
        allUsd: spendSnap.allUsd,
        sessionUsd: sessionId ? (spendSnap.sessionUsdByConversation[sessionId] ?? 0) : 0,
      },
      git: readGitSummary(cwd),
      activity: readClaudeTranscriptActivity(transcriptPath),
      accountLabel: resolveConnectedClaudeAccountLabel(process.env),
      columns: readTerminalColumns(),
      now,
    });
    if (output) {
      process.stdout.write(`${output}\n`);
    }
    return;
  }

  if (mode === 'agy') {
    const raw = await readStdinText();
    if (!raw.trim()) return;
    let payload: AgyStatusPayload;
    try {
      payload = JSON.parse(raw) as AgyStatusPayload;
    } catch {
      return;
    }
    const now = new Date();
    const nowMs = now.getTime();
    const g5Reset = payload.quota?.['gemini-5h']?.reset_in_seconds;
    const g7Reset = payload.quota?.['gemini-weekly']?.reset_in_seconds;
    const fiveHourStart = typeof g5Reset === 'number' && g5Reset > 0 ? nowMs + g5Reset * 1000 - FIVE_HOURS_MS : null;
    const sevenDayStart = typeof g7Reset === 'number' && g7Reset > 0 ? nowMs + g7Reset * 1000 - SEVEN_DAYS_MS : null;

    const convId = payload.conversation_id ?? '';
    const spendSnap = scanProviderSpend({
      provider: 'agy',
      now,
      fiveHourWindowStartMs: fiveHourStart,
      sevenDayWindowStartMs: sevenDayStart,
      priorityConversationId: convId || null,
      budgetMs: 2_500,
    });
    const cwd = payload.workspace?.project_dir ?? payload.workspace?.current_dir ?? payload.cwd ?? process.cwd();
    const output = renderAgyPanel(payload, {
      spend: {
        fiveHourUsd: fiveHourStart !== null ? spendSinceTimestamp(spendSnap.recentMinutesUsd, fiveHourStart) : spendSnap.fiveHourUsd,
        sevenDayUsd: sevenDayStart !== null ? spendSinceTimestamp(spendSnap.recentMinutesUsd, sevenDayStart) : spendSnap.sevenDayUsd,
        monthUsd: spendSnap.monthUsd,
        allUsd: spendSnap.allUsd,
        sessionUsd: convId ? (spendSnap.sessionUsdByConversation[convId] ?? 0) : 0,
      },
      git: readGitSummary(cwd),
      columns: readTerminalColumns(payload.terminal_width),
      now,
    });
    if (output) {
      process.stdout.write(`${output}\n`);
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
  void runCliStatuslineEntrypoint(process.argv.slice(2)).catch(() => {
    process.exitCode = 0;
  });
}
