import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { estimateTokenCost } from './pricing';
import { readGitSummary } from './gitInfo';
import * as transcriptSpendMod from './transcriptSpend';
import * as entrypointMod from './cliStatuslineEntrypoint';
const { scanProviderSpend } = transcriptSpendMod;
import { renderClaudePanel, renderAgyPanel, renderCodexUiTree } from './renderPanel';
import { handleCodexStatuslineRpc } from './codexMcpServer';
import { scanFileLinesBackward, scanFileLinesForward } from './transcriptLines';

const ANSI_RE = /\u001b\[[0-9;]*m/g;
const stripAnsi = (value: string): string => value.replace(ANSI_RE, '');

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('pricing', () => {
  it('prices Claude, Codex/OpenAI, and Gemini/Antigravity models with cache discounts', () => {
    const opus = estimateTokenCost('claude-opus-5-5', {
      inputTokens: 100_000,
      outputTokens: 10_000,
      cacheWrite5mTokens: 50_000,
      cacheReadTokens: 200_000,
    });
    // 0.1*4 + 0.01*20 + 0.05*5 + 0.2*0.2 = 0.4 + 0.2 + 0.25 + 0.04 = 0.89
    expect(opus.totalUsd).toBeCloseTo(0.89, 5);

    const codex = estimateTokenCost('gpt-6.2-sol', {
      inputTokens: 100_000,
      outputTokens: 20_000,
      cacheReadTokens: 400_000,
    });
    expect(codex.totalUsd).toBeGreaterThan(0.2);

    const agy = estimateTokenCost('Gemini 4 Carbon (High)', {
      inputTokens: 100_000,
      outputTokens: 20_000,
      cacheReadTokens: 300_000,
    });
    expect(agy.totalUsd).toBeGreaterThan(0.2);
  });

  it('prices Claude Fable 5.2 and Mythos 5.2 at their published rates', () => {
    for (const model of ['claude-fable-5-2', 'claude-mythos-5-2']) {
      const cost = estimateTokenCost(model, {
        inputTokens: 100_000,
        outputTokens: 10_000,
        cacheWrite5mTokens: 50_000,
        cacheWrite1hTokens: 50_000,
        cacheReadTokens: 200_000,
      });
      // 0.1*8 + 0.01*40 + 0.05*10 + 0.05*16 + 0.2*0.2 = 0.8 + 0.4 + 0.5 + 0.8 + 0.04 = 2.54
      expect(cost.totalUsd).toBeCloseTo(2.54, 5);
      const fast = estimateTokenCost(model, {
        inputTokens: 100_000,
        outputTokens: 10_000,
        cacheWrite5mTokens: 50_000,
        cacheWrite1hTokens: 50_000,
        cacheReadTokens: 200_000,
        fastMode: true,
      });
      expect(fast.totalUsd).toBeCloseTo(5.08, 5);
    }
  });

  it('prices Opus 5.6 and Sonnet 5.6 (and Sonnet 5.5 cache reads) at their published rates', () => {
    const usage = {
      inputTokens: 100_000,
      outputTokens: 10_000,
      cacheWrite5mTokens: 50_000,
      cacheWrite1hTokens: 50_000,
      cacheReadTokens: 1_000_000,
    };
    // 0.1*4 + 0.01*20 + 0.05*5 + 0.05*8 + 1*0.2 = 0.4 + 0.2 + 0.25 + 0.4 + 0.2 = 1.45
    expect(estimateTokenCost('claude-opus-5-6', usage).totalUsd).toBeCloseTo(1.45, 5);
    expect(estimateTokenCost('claude-opus-5-6', { ...usage, fastMode: true }).totalUsd).toBeCloseTo(2.9, 5);
    // 0.1*2 + 0.01*10 + 0.05*2.5 + 0.05*4 + 1*0.1 = 0.2 + 0.1 + 0.125 + 0.2 + 0.1 = 0.725
    for (const model of ['claude-sonnet-5-6', 'claude-sonnet-5-5']) {
      expect(estimateTokenCost(model, usage).totalUsd).toBeCloseTo(0.725, 5);
    }
  });
});

describe('gitInfo', () => {
  it('reads branch from .git/HEAD directly even when git status is skipped (e.g. shared mounts)', () => {
    const repo = makeTempDir('pc-git-');
    mkdirSync(join(repo, '.git'), { recursive: true });
    writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/pigger\n');
    const nested = join(repo, 'apps', 'cli');
    mkdirSync(nested, { recursive: true });

    const summary = readGitSummary(nested, { skipSubprocess: true });
    expect(summary).toEqual({ branch: 'pigger', dirty: false, ahead: 0, behind: 0 });
  });
});

describe('transcriptSpend', () => {
  it('incrementally aggregates Claude, Codex, and Agy transcripts without double-counting', () => {
    const root = makeTempDir('pc-spend-');
    const cacheRoot = join(root, 'cache');
    const now = new Date('2026-11-29T10:00:00Z');

    // 1. Claude JSONL (dedupes streaming updates by message.id)
    const claudeDir = join(root, 'claude', 'proj-a');
    mkdirSync(claudeDir, { recursive: true });
    const claudeFile = join(claudeDir, 's1.jsonl');
    writeFileSync(
      claudeFile,
      [
        JSON.stringify({
          timestamp: '2026-11-29T09:00:00Z',
          message: { id: 'm1', model: 'claude-opus-5-5', usage: { input_tokens: 10_000, output_tokens: 500 } },
        }),
        JSON.stringify({
          timestamp: '2026-11-29T09:00:02Z',
          message: { id: 'm1', model: 'claude-opus-5-5', usage: { input_tokens: 10_000, output_tokens: 2_000 } },
        }),
      ].join('\n') + '\n',
    );
    const claudeFirst = scanProviderSpend({ provider: 'claude', roots: [join(root, 'claude')], cacheDir: cacheRoot, now });
    // 10k * $4/M + 2k * $20/M = 0.04 + 0.04 = 0.08
    expect(claudeFirst.monthUsd).toBeCloseTo(0.08, 4);

    appendFileSync(
      claudeFile,
      JSON.stringify({
        timestamp: '2026-11-29T09:30:00Z',
        message: { id: 'm2', model: 'claude-opus-5-5', usage: { input_tokens: 5_000, output_tokens: 1_000 } },
      }) + '\n',
    );
    const claudeSecond = scanProviderSpend({ provider: 'claude', roots: [join(root, 'claude')], cacheDir: cacheRoot, now });
    // + (5k * $4/M + 1k * $20/M = 0.04) => 0.12
    expect(claudeSecond.monthUsd).toBeCloseTo(0.12, 4);

    // 2. Codex rollout JSONL (uses last_token_usage delta, input_tokens includes cached_input_tokens, skips duplicate total_tokens)
    const codexDir = join(root, 'codex', '2026', '11', '29');
    mkdirSync(codexDir, { recursive: true });
    writeFileSync(
      join(codexDir, 'rollout-1.jsonl'),
      [
        JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-6.2-sol' } }),
        JSON.stringify({
          timestamp: '2026-11-29T09:10:00Z',
          type: 'event_msg',
          payload: {
            type: 'token_count',
            info: {
              total_token_usage: { input_tokens: 20_000, cached_input_tokens: 5_000, output_tokens: 1_000, total_tokens: 21_000 },
              last_token_usage: { input_tokens: 20_000, cached_input_tokens: 5_000, output_tokens: 1_000, total_tokens: 21_000 },
            },
          },
        }),
        // Duplicate snapshot with identical total_tokens must not double-count
        JSON.stringify({
          timestamp: '2026-11-29T09:10:01Z',
          type: 'event_msg',
          payload: {
            type: 'token_count',
            info: {
              total_token_usage: { input_tokens: 20_000, cached_input_tokens: 5_000, output_tokens: 1_000, total_tokens: 21_000 },
              last_token_usage: { input_tokens: 20_000, cached_input_tokens: 5_000, output_tokens: 1_000, total_tokens: 21_000 },
            },
          },
        }),
      ].join('\n') + '\n',
    );
    const codexSpend = scanProviderSpend({ provider: 'codex', roots: [join(root, 'codex')], cacheDir: cacheRoot, now });
    const expectedCodexOnce = estimateTokenCost('gpt-6.2-sol', {
      inputTokens: 15_000,
      cacheReadTokens: 5_000,
      outputTokens: 1_000,
    }).totalUsd;
    expect(codexSpend.monthUsd).toBeCloseTo(expectedCodexOnce, 5);

    // 3. Antigravity transcript.jsonl
    const agyDir = join(root, 'agy', 'conv-1', '.system_generated', 'logs');
    mkdirSync(agyDir, { recursive: true });
    writeFileSync(
      join(agyDir, 'transcript.jsonl'),
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-11-29T09:20:00Z',
        model: 'gemini-4-carbon-high',
        input_tokens: 10_000,
        cache_read_tokens: 30_000,
        output_tokens: 2_000,
      }) + '\n',
    );
    const agySpend = scanProviderSpend({ provider: 'agy', roots: [join(root, 'agy')], cacheDir: cacheRoot, now });
    const expectedAgy = estimateTokenCost('gemini-4-carbon-high', {
      inputTokens: 10_000,
      cacheReadTokens: 30_000,
      outputTokens: 2_000,
    }).totalUsd;
    expect(agySpend.monthUsd).toBeCloseTo(expectedAgy, 5);
    expect(agySpend.sessionUsdByConversation['conv-1']).toBeCloseTo(expectedAgy, 5);
    expect(agySpend.complete).toBe(true);
  });

  it('counts no turn that another service answered in a Claude conversation', () => {
    const root = makeTempDir('pc-spend-third-party-');
    const project = join(root, 'claude', 'proj-a');
    mkdirSync(project, { recursive: true });
    const turn = (id: string, model: string) => JSON.stringify({
      timestamp: '2026-11-29T09:00:00Z',
      message: { id, model, usage: { input_tokens: 10_000, output_tokens: 2_000 } },
    });
    writeFileSync(join(project, 's1.jsonl'), `${turn('m1', 'big-model')}\n${turn('m2', 'claude-opus-5-5')}\n`);

    const spend = scanProviderSpend({
      provider: 'claude', roots: [join(root, 'claude')], cacheDir: join(root, 'cache'), now: new Date('2026-11-29T10:00:00Z'),
    });

    expect(spend.allUsd).toBeCloseTo(estimateTokenCost('claude-opus-5-5', { inputTokens: 10_000, outputTokens: 2_000 }).totalUsd, 5);
  });

  it('counts each transcript once when two roots reach the same directory through a link', () => {
    const root = makeTempDir('pc-spend-link-');
    const now = new Date('2026-11-29T10:00:00Z');
    const sharedRoot = join(root, 'claude', 'projects');
    const projectDir = join(sharedRoot, 'proj-a');
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(
      join(projectDir, 's1.jsonl'),
      JSON.stringify({
        timestamp: '2026-11-29T09:00:00Z',
        message: { id: 'm1', model: 'claude-opus-5-5', usage: { input_tokens: 10_000, output_tokens: 2_000 } },
      }) + '\n',
    );
    // A connected-account home shares the ambient transcripts by linking its projects directory to them.
    const accountHome = join(root, 'account-home');
    mkdirSync(accountHome, { recursive: true });
    const linkedRoot = join(accountHome, 'projects');
    symlinkSync(sharedRoot, linkedRoot, process.platform === 'win32' ? 'junction' : 'dir');

    const single = scanProviderSpend({ provider: 'claude', roots: [sharedRoot], cacheDir: join(root, 'cache-single'), now });
    const both = scanProviderSpend({
      provider: 'claude',
      roots: [linkedRoot, sharedRoot],
      cacheDir: join(root, 'cache-both'),
      now,
    });

    // 10k * $4/M + 2k * $20/M = 0.04 + 0.04 = 0.08
    expect(single.allUsd).toBeCloseTo(0.08, 4);
    expect(both.allUsd).toBeCloseTo(single.allUsd, 6);
    expect(both.monthUsd).toBeCloseTo(single.monthUsd, 6);
    expect(both.sevenDayUsd).toBeCloseTo(single.sevenDayUsd, 6);
    expect(both.fiveHourUsd).toBeCloseTo(single.fiveHourUsd, 6);
    expect(both.sessionUsdByConversation).toEqual(single.sessionUsdByConversation);
  });

  it('compacts older historical turns by month while preserving all-time/session totals and supporting bounded-budget incremental scans', () => {
    const root = makeTempDir('pc-spend-compact-');
    const cacheRoot = join(root, 'cache');
    const now = new Date('2026-11-29T10:00:00Z');
    const claudeDir = join(root, 'claude', 'proj-b');
    mkdirSync(claudeDir, { recursive: true });

    // Older archive file from prior month + earlier in current month (> 8 days ago)
    const oldFile = join(claudeDir, 'old-session.jsonl');
    writeFileSync(
      oldFile,
      [
        JSON.stringify({
          timestamp: '2026-10-15T12:00:00Z',
          message: { id: 'oct-1', model: 'claude-opus-5-5', usage: { input_tokens: 100_000, output_tokens: 10_000 } },
        }),
        JSON.stringify({
          timestamp: '2026-11-05T12:00:00Z',
          message: { id: 'nov-early', model: 'claude-opus-5-5', usage: { input_tokens: 50_000, output_tokens: 5_000 } },
        }),
      ].join('\n') + '\n',
    );

    // Recent active session file
    const activeFile = join(claudeDir, 'active-session.jsonl');
    writeFileSync(
      activeFile,
      [
        // Non-usage progress/tool line must be skipped cheaply without affecting totals
        JSON.stringify({ type: 'user', message: { content: 'hello world' } }),
        JSON.stringify({
          timestamp: '2026-11-29T09:45:00Z',
          message: { id: 'live-1', model: 'claude-opus-5-5', usage: { input_tokens: 25_000, output_tokens: 2_500 } },
        }),
      ].join('\n') + '\n',
    );

    // Budget = 0ms still processes at least the highest-priority active session first
    const firstSlice = scanProviderSpend({
      provider: 'claude',
      roots: [join(root, 'claude')],
      cacheDir: cacheRoot,
      priorityConversationId: 'active-session',
      budgetMs: 0,
      now,
    });
    // live-1 = 0.025*4 + 0.0025*20 = 0.15
    expect(firstSlice.sessionUsdByConversation['active-session']).toBeCloseTo(0.15, 5);
    expect(firstSlice.complete).toBe(false);

    // Next slice finishes remaining archive file and converges exact month/all totals
    const converged = scanProviderSpend({
      provider: 'claude',
      roots: [join(root, 'claude')],
      cacheDir: cacheRoot,
      now,
    });
    expect(converged.complete).toBe(true);
    // oct-1 = 0.60, nov-early = 0.30, live-1 = 0.15
    expect(converged.fiveHourUsd).toBeCloseTo(0.15, 5);
    expect(converged.sevenDayUsd).toBeCloseTo(0.15, 5);
    expect(converged.monthUsd).toBeCloseTo(0.45, 5);
    expect(converged.allUsd).toBeCloseTo(1.05, 5);
    expect(converged.sessionUsdByConversation['old-session']).toBeCloseTo(0.9, 5);
  });
});

describe('renderPanel', () => {
  const now = new Date('2026-11-29T10:00:00Z');

  it('renders Agy multi-line panel with unified USED %, reset countdowns, spend columns, account, and activity', () => {
    const output = renderAgyPanel(
      {
        conversation_id: 'conv-1',
        cwd: '/home/user/piggercode',
        model: { id: 'Gemini 4 Carbon (High)', display_name: 'Gemini 4 Carbon (High)', effort: 'high' },
        context_window: {
          used_percentage: 14.7,
          context_window_size: 1_048_576,
          total_input_tokens: 154_344,
          total_output_tokens: 40_129,
          current_usage: { cache_read_input_tokens: 162_540 },
        },
        quota: {
          'gemini-5h': { remaining_fraction: 0.91, reset_in_seconds: 4320 },
          'gemini-weekly': { remaining_fraction: 0.95, reset_in_seconds: 372600 },
          '3p-5h': { remaining_fraction: 1, reset_in_seconds: 0 },
          '3p-weekly': { remaining_fraction: 1, reset_in_seconds: 0 },
        },
        email: 'dev@example.test',
        plan_tier: 'Google AI Pro',
        cycle_mode: 'auto',
        agent_state: 'working',
        task_count: 1,
        subagents: [{ name: 'r1', role: 'Researcher', status: 'running' }],
        terminal_width: 110,
      },
      {
        spend: { fiveHourUsd: 4.2, sevenDayUsd: 28.5, monthUsd: 186, allUsd: 412, sessionUsd: 1.42 },
        git: { branch: 'pigger', dirty: false, ahead: 0, behind: 0 },
        now,
      },
    );

    const plain = stripAnsi(output);
    // Remaining 0.91 -> 9% used (NOT 91%!)
    expect(plain).toContain('Context');
    expect(plain).toContain('15%');
    expect(plain).toContain('Gem 5h');
    expect(plain).toContain('9%');
    expect(plain).toContain('resets in 1h 12m');
    expect(plain).toContain('Gem 7d');
    expect(plain).toContain('5%');
    expect(plain).toContain('session');
    expect(plain).toContain('$1.42');
    expect(plain).toContain('month');
    expect(plain).toContain('$186');
    expect(plain).toContain('all');
    expect(plain).toContain('$412');
    expect(plain).toContain('Gemini 4 Carbon');
    expect(plain).toContain('dev@example.test');
    expect(plain).toContain('piggercode ⎇ pigger');
    expect(plain).toContain('Researcher');
    // Must never emit standalone 10+ horizontal rule lines that would confuse agyScreen findInputBox
    for (const line of plain.split('\n')) {
      expect(/^─{10,}$/.test(line.trim())).toBe(false);
    }
  });

  it('renders Claude multi-line panel without triggering limit-notice regexes', () => {
    const output = renderClaudePanel(
      {
        model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' },
        effort: { level: 'xhigh' },
        cwd: '/home/user/piggercode',
        context_window: {
          used_percentage: 78,
          context_window_size: 1_000_000,
          current_usage: { input_tokens: 480_000, cache_read_input_tokens: 300_000 },
        },
        prompt_cache: { warm: true, caching_observed: true, ttl: '1h', expires_at: Math.floor(now.getTime() / 1000) + 3480, recache_tokens_if_cold: 300_000 },
        cost: { total_cost_usd: 8.35 },
      },
      {
        quota: {
          five_hour: { utilization: 100, resets_at: '2026-11-29T11:48:00Z' },
          seven_day: { utilization: 35, resets_at: '2026-12-04T12:00:00Z' },
        },
        spend: { fiveHourUsd: 88.4, sevenDayUsd: 429, monthUsd: 3100, allUsd: 3500, sessionUsd: 8.35 },
        git: { branch: 'pigger', dirty: true, ahead: 1, behind: 0 },
        accountLabel: 'work',
        columns: 110,
        now,
      },
    );
    const plain = stripAnsi(output);
    expect(plain).toContain('Context');
    expect(plain).toContain('78%');
    expect(plain).toContain('780k/1.0M');
    expect(plain).toContain('cache 58m');
    expect(plain).toContain('rebuild $2.40');
    expect(plain).toContain('5-hour');
    expect(plain).toContain('100%');
    expect(plain).toContain('resets in 1h 48m');
    expect(plain).toContain('Opus 5.5');
    expect(plain).toContain('work');
    // Must not match CLAUDE_LIMIT_NOTICE_RE
    expect(/(?:you(?:'ve| have)\s+hit\s+your\s+limit|claude\s+usage\s+limit\s+reached|rate\s+limit\s+(?:reached|exceeded)|resets\s+\d{1,2}(?::\d{2})?\s*(?:am|pm))/i.test(plain)).toBe(false);
  });

  it.each([110, 44])('names no amount and no Claude quota for a model of another service (%i columns)', (columns) => {
    const plain = stripAnsi(renderClaudePanel(
      {
        model: { id: 'big-model[1m]', display_name: 'big-model[1m]' },
        cwd: '/home/user/piggercode',
        context_window: { used_percentage: 20, context_window_size: 200_000, current_usage: { input_tokens: 40_000 } },
        prompt_cache: { warm: true, caching_observed: true, ttl: '5m', expires_at: Math.floor(now.getTime() / 1000) + 200, recache_tokens_if_cold: 40_000 },
        cost: { total_cost_usd: 8.35 },
      },
      {
        quota: null,
        spend: { fiveHourUsd: 88.4, sevenDayUsd: 429, monthUsd: 3100, allUsd: 3500, sessionUsd: 8.35 },
        accountLabel: 'other',
        columns,
        now,
      },
    ));

    expect(plain).toContain('40k/200k');
    expect(plain).toContain('big-model[1m]');
    expect(plain).toContain('other');
    expect(plain).not.toMatch(/\$|session|month|rebuild|5-hour|Weekly/);
  });

  it('renders Codex single-row UiTree within Codex node/depth budgets and responds via MCP resources/read', () => {
    const state = {
      account: {
        rate_limits: [
          {
            limit_id: 'codex',
            limit_name: null,
            primary_limit: { used_percent: 18, window_minutes: 300, resets_at: Math.floor(now.getTime() / 1000) + 6480 },
            secondary_limit: { used_percent: 35, window_minutes: 10080, resets_at: Math.floor(now.getTime() / 1000) + 439200 },
          },
        ],
      },
      thread: {
        id: 't-1',
        agent: { state: 'working' },
        model: { display_name: 'GPT 6.2 Sol', id: 'gpt-6.2-sol', reasoning_level: 'high', service_tier: 'fast' },
        workspace: { cwd: '/home/user/piggercode' },
        usage: {
          context: { used_percentage: 31, used_tokens: 84_000, context_window_size: 272_000 },
          total: { total_input_tokens: 100_000, cache_read_input_tokens: 80_000, cache_write_input_tokens: 0, other_input_tokens: 20_000, output_tokens: 5_000 },
        },
      },
    };
    const tree = renderCodexUiTree(state, {
      spend: { fiveHourUsd: 14.2, sevenDayUsd: 89, monthUsd: 420, allUsd: 980, sessionUsd: 1.2 },
      git: { branch: 'pigger', dirty: false, ahead: 0, behind: 0 },
      now,
    });
    const serialized = JSON.stringify(tree);
    expect(typeof tree === 'object' && tree !== null ? tree.props : null).toEqual({ gap: 1, wrap: 'nowrap' });
    expect(serialized.length).toBeLessThan(16_384);
    expect(serialized).toContain('Ctx');
    expect(serialized).toContain('31%');
    expect(serialized).toContain('18%');
    expect(serialized).toContain('35%');
    expect(serialized).toContain('$980');
    expect(serialized).toContain('GPT 6.2 Sol');

    const toolsList = handleCodexStatuslineRpc('tools/list', {}, () => tree);
    expect((toolsList as { tools: Array<{ name: string }> }).tools[0]?.name).toBe('statusline');

    const readRes = handleCodexStatuslineRpc(
      'resources/read',
      { uri: 'ui://piggercode/statusline', _meta: { 'com.openai/codex-statusline-state': state } },
      () => tree,
    ) as { contents: Array<{ text: string }> };
    expect(JSON.parse(readRes.contents[0]!.text)).toEqual(tree);
  });
});


describe("statusline hang regressions", () => {
  it("skips git summary before touching cwd when cwd lies in a PiggerCode shared folder", () => {
    const repo = makeTempDir("pc-git-shared-");
    mkdirSync(join(repo, ".git"), { recursive: true });
    writeFileSync(join(repo, ".git", "HEAD"), "ref: refs/heads/pigger\n");

    const summary = (readGitSummary as unknown as (cwd: string, opts?: Record<string, unknown>) => unknown)(
      repo,
      { inSharedFolder: () => true },
    );
    expect(summary).toBeNull();
  });

  it("discovers both .gemini/antigravity-cli/brain and .gemini/antigravity/brain and bounds intra-file chunk scans by budgetMs", () => {
    const resolveRoots = (transcriptSpendMod as Record<string, unknown>).resolveDefaultProviderSpendRoots as
      | ((provider: string, env?: NodeJS.ProcessEnv, home?: string, transcriptPath?: string | null) => string[])
      | undefined;
    expect(typeof resolveRoots).toBe("function");
    const roots = resolveRoots!(
      "agy",
      { HOME: "/home/u" },
      "/home/u",
      "/custom/agy-brain/conv-1/.system_generated/logs/transcript.jsonl",
    );
    expect(roots).toContain("/home/u/.gemini/antigravity-cli/brain");
    expect(roots).toContain("/home/u/.gemini/antigravity/brain");
    expect(roots).toContain("/custom/agy-brain");

    // >4MB single transcript file must pause at chunk boundary when budgetMs is 0 and resume from saved offset
    const root = makeTempDir("pc-spend-chunk-");
    const cacheDir = join(root, "cache");
    const convDir = join(root, "brain", "conv-big", ".system_generated", "logs");
    mkdirSync(convDir, { recursive: true });
    const pad = "x".repeat(2048);
    // ~5MB (> 4MB READ_CHUNK_BYTES) on a dormant (>2h old) transcript, with a duplicate step_index spanning the 4MB boundary
    const boundaryIdx = Math.floor((4 * 1024 * 1024) / 2160);
    const lines = Array.from({ length: 2400 }, (_, idx) => JSON.stringify({
      step_index: idx === boundaryIdx + 5 ? boundaryIdx - 2 : idx + 1,
      created_at: "2026-11-30T07:00:00Z",
      model: "gemini-4-neon-high",
      input_tokens: 1000,
      cache_read_tokens: 0,
      output_tokens: 100,
      pad,
    })).join("\n") + "\n";
    const bigTranscript = join(convDir, "transcript.jsonl");
    writeFileSync(bigTranscript, lines);

    const singlePassCache = join(root, "cache-single");
    const baseline = scanProviderSpend({
      provider: "agy",
      roots: [join(root, "brain")],
      cacheDir: singlePassCache,
      budgetMs: 5_000,
      now: new Date("2026-11-30T10:05:00Z"),
    });

    const partial = scanProviderSpend({
      provider: "agy",
      roots: [join(root, "brain")],
      cacheDir,
      budgetMs: 0,
      now: new Date("2026-11-30T10:05:00Z"),
    });
    expect(partial.complete).toBe(false);
    expect(partial.allUsd).toBeGreaterThan(0);

    const finished = scanProviderSpend({
      provider: "agy",
      roots: [join(root, "brain")],
      cacheDir,
      budgetMs: 5_000,
      now: new Date("2026-11-30T10:05:00Z"),
    });
    expect(finished.complete).toBe(true);
    expect(finished.allUsd).toBeGreaterThan(partial.allUsd);
    expect(finished.allUsd).toBeCloseTo(baseline.allUsd, 8);
  });

  it("renders agy statusline non-blockingly from local snapshot and refreshes asynchronously once per lock window", async () => {
    const root = makeTempDir("pc-sl-nonblock-");
    const cacheDir = join(root, "cache");
    const brainDir = join(root, "brain");
    const convId = "conv-nb-1";
    const transcriptDir = join(brainDir, convId, ".system_generated", "logs");
    mkdirSync(transcriptDir, { recursive: true });
    const transcriptPath = join(transcriptDir, "transcript.jsonl");
    writeFileSync(
      transcriptPath,
      JSON.stringify({
        created_at: "2026-11-30T10:00:00Z",
        model: "Gemini 4 Carbon (High)",
        input_tokens: 100_000,
        output_tokens: 20_000,
      }) + "\n",
    );
    const repoDir = join(root, "repo");
    mkdirSync(join(repoDir, ".git"), { recursive: true });
    writeFileSync(join(repoDir, ".git", "HEAD"), "ref: refs/heads/feat-fast\n");

    const spawned: string[][] = [];
    const outputs: string[] = [];
    const payload = JSON.stringify({
      conversation_id: convId,
      transcript_path: transcriptPath,
      cwd: repoDir,
      model: { id: "Gemini 4 Carbon (High)", display_name: "Gemini 4 Carbon (High)" },
      terminal_width: 110,
      agent_state: "working",
    });

    const runEntry = entrypointMod.runCliStatuslineEntrypoint as unknown as (
      argv: readonly string[],
      deps?: Record<string, unknown>,
    ) => Promise<void>;

    // Cold render: returns immediately without scanning brain/ synchronously, schedules 1 refresh
    await runEntry(["agy"], {
      stdinText: payload,
      cacheDir,
      roots: [brainDir],
      writeStdout: (s: string) => outputs.push(s),
      spawnBackground: (args: string[]) => spawned.push(args),
    });
    expect(outputs).toHaveLength(1);
    expect(stripAnsi(outputs[0]!)).toContain("$0.00");
    expect(spawned).toHaveLength(1);

    // Second render 100ms later while lock is active: does NOT spawn a duplicate background worker
    await runEntry(["agy"], {
      stdinText: payload,
      cacheDir,
      roots: [brainDir],
      writeStdout: (s: string) => outputs.push(s),
      spawnBackground: (args: string[]) => spawned.push(args),
    });
    expect(spawned).toHaveLength(1);

    // Execute the scheduled background refresh command
    const refreshIdx = spawned[0]!.indexOf("__refresh-panel-snapshot");
    expect(refreshIdx).toBeGreaterThanOrEqual(0);
    await runEntry(spawned[0]!.slice(refreshIdx), { cacheDir, roots: [brainDir], gitSkipSubprocess: true });

    // Warm render: immediately shows refreshed spend and branch without spawning another worker
    outputs.length = 0;
    await runEntry(["agy"], {
      stdinText: payload,
      cacheDir,
      roots: [brainDir],
      writeStdout: (s: string) => outputs.push(s),
      spawnBackground: (args: string[]) => spawned.push(args),
    });
    expect(outputs).toHaveLength(1);
    expect(stripAnsi(outputs[0]!)).not.toContain("all $0.00");
    expect(stripAnsi(outputs[0]!)).toContain("feat-fast");
    expect(spawned).toHaveLength(1);
  });

  it("relocates statusline process cwd on POSIX while preserving relative env paths, quota positional arg, and Claude account label semantics", async () => {
    const relocate = (entrypointMod as Record<string, unknown>).relocateStatuslineProcessCwd as
      | ((argv?: readonly string[], env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform) => string[])
      | undefined;
    expect(typeof relocate).toBe("function");

    const root = makeTempDir("pc-sl-relocate-");
    const repoSubdir = join(root, "my-secret-repo");
    mkdirSync(repoSubdir, { recursive: true });
    const origCwd = process.cwd();
    const savedRawClaude = process.env.PIGGERCODE_STATUSLINE_RAW_CLAUDE_CONFIG_DIR;
    const savedClaudeCfg = process.env.CLAUDE_CONFIG_DIR;
    try {
      const fakeUserHome = join(root, "fake-home");
      mkdirSync(fakeUserHome, { recursive: true });
      process.chdir(repoSubdir);
      const fakeEnv: NodeJS.ProcessEnv = {
        HOME: fakeUserHome,
        PIGGERCODE_HOME_DIR: " .pc-home ",
        CLAUDE_CONFIG_DIR: " .claude-custom ",
        CODEX_HOME: "~/.codex-rel",
        XDG_CACHE_HOME: ".cache-rel",
      };
      const rebasedArgv = relocate!(["__refresh-claude-quota", " .claude-arg "], fakeEnv, "linux");
      if (process.platform !== "win32") {
        expect(process.cwd()).toBe("/");
      }
      expect(rebasedArgv).toEqual(["__refresh-claude-quota", join(repoSubdir, ".claude-arg")]);
      expect(fakeEnv.PIGGERCODE_HOME_DIR).toBe(join(repoSubdir, ".pc-home"));
      expect(fakeEnv.CLAUDE_CONFIG_DIR).toBe(join(repoSubdir, ".claude-custom"));
      expect(fakeEnv.PIGGERCODE_STATUSLINE_RAW_CLAUDE_CONFIG_DIR).toBe(" .claude-custom ");
      expect(fakeEnv.CODEX_HOME).toBe(join(fakeUserHome, ".codex-rel"));
      expect(fakeEnv.XDG_CACHE_HOME).toBe(join(repoSubdir, ".cache-rel"));

      const tildeEnv: NodeJS.ProcessEnv = {
        HOME: fakeUserHome,
        PIGGERCODE_HOME_DIR: "~/.piggercode-dev",
        CLAUDE_CONFIG_DIR: "~/.claude",
      };
      const tildeArgv = relocate!(["__refresh-claude-quota", "~/.claude-quota-arg"], tildeEnv, "linux");
      expect(tildeArgv).toEqual(["__refresh-claude-quota", join(fakeUserHome, ".claude-quota-arg")]);
      expect(tildeEnv.PIGGERCODE_HOME_DIR).toBe(join(fakeUserHome, ".piggercode-dev"));
      expect(tildeEnv.CLAUDE_CONFIG_DIR).toBe(join(fakeUserHome, ".claude"));
      expect(tildeEnv.PIGGERCODE_STATUSLINE_RAW_CLAUDE_CONFIG_DIR).toBe("~/.claude");

      // Verify Claude panel account label does NOT leak `my-secret-repo` from rebased CLAUDE_CONFIG_DIR
      process.env.CLAUDE_CONFIG_DIR = fakeEnv.CLAUDE_CONFIG_DIR;
      process.env.PIGGERCODE_STATUSLINE_RAW_CLAUDE_CONFIG_DIR = fakeEnv.PIGGERCODE_STATUSLINE_RAW_CLAUDE_CONFIG_DIR;
      const outputs: string[] = [];
      const runEntry = entrypointMod.runCliStatuslineEntrypoint as unknown as (
        argv: readonly string[],
        deps?: Record<string, unknown>,
      ) => Promise<void>;
      await runEntry(["claude"], {
        stdinText: JSON.stringify({
          session_id: "s-label-check",
          cwd: "/tmp/work",
          model: { display_name: "Claude Opus" },
        }),
        cacheDir: join(root, "cache"),
        roots: [join(root, "empty-projects")],
        writeStdout: (s: string) => outputs.push(s),
        spawnBackground: () => undefined,
      });
      expect(outputs).toHaveLength(1);
      expect(stripAnsi(outputs[0]!)).not.toContain("my-secret-repo");

      // Also verify `CLAUDE_CONFIG_DIR=~/.claude` does not label the account with `~`
      const savedHome = process.env.HOME;
      try {
        process.env.HOME = fakeUserHome;
        process.env.CLAUDE_CONFIG_DIR = tildeEnv.CLAUDE_CONFIG_DIR;
        process.env.PIGGERCODE_STATUSLINE_RAW_CLAUDE_CONFIG_DIR = tildeEnv.PIGGERCODE_STATUSLINE_RAW_CLAUDE_CONFIG_DIR;
        const tildeOutputs: string[] = [];
        await runEntry(["claude"], {
          stdinText: JSON.stringify({
            session_id: "s-tilde-label-check",
            cwd: "/tmp/work",
            model: { display_name: "Claude Opus" },
          }),
          cacheDir: join(root, "cache"),
          roots: [join(root, "empty-projects")],
          writeStdout: (s: string) => tildeOutputs.push(s),
          spawnBackground: () => undefined,
        });
        expect(tildeOutputs).toHaveLength(1);
        expect(stripAnsi(tildeOutputs[0]!)).not.toContain("[~]");
        expect(stripAnsi(tildeOutputs[0]!)).not.toContain("(~)");
        expect(stripAnsi(tildeOutputs[0]!)).not.toMatch(/(?:^|\s|\|)~/);
      } finally {
        if (savedHome === undefined) delete process.env.HOME;
        else process.env.HOME = savedHome;
      }
    } finally {
      process.chdir(origCwd);
      if (savedClaudeCfg === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = savedClaudeCfg;
      if (savedRawClaude === undefined) delete process.env.PIGGERCODE_STATUSLINE_RAW_CLAUDE_CONFIG_DIR;
      else process.env.PIGGERCODE_STATUSLINE_RAW_CLAUDE_CONFIG_DIR = savedRawClaude;
    }
  });
});

describe('transcriptLines', () => {
  it('yields whole lines in either direction across read chunks and stops when asked', () => {
    const root = makeTempDir('pc-sl-lines-');
    const file = join(root, 't.jsonl');
    // Lines longer than a read chunk (64 KiB), two-byte characters split by chunk edges (the odd
    // offset), an order-sensitive long line, a blank line, and no final newline.
    const ordered = Array.from({ length: 25_000 }, (_, i) => i.toString(36).padStart(5, '0')).join(',');
    const lines = ['ab', 'é'.repeat(70_000), ordered, '', 'c', 'あ'.repeat(30_000), 'last'];
    writeFileSync(file, lines.join('\n'));
    const expected = lines.filter(Boolean);

    const backward: string[] = [];
    scanFileLinesBackward(file, (line) => {
      backward.push(line);
      return false;
    });
    expect(backward).toEqual([...expected].reverse());

    const forward: string[] = [];
    scanFileLinesForward(file, (line) => {
      forward.push(line);
      return false;
    });
    expect(forward).toEqual(expected);

    const stopped: string[] = [];
    scanFileLinesBackward(file, (line) => {
      stopped.push(line);
      return line === ordered;
    });
    expect(stopped).toEqual(['last', 'あ'.repeat(30_000), 'c', ordered]);

    let calls = 0;
    scanFileLinesForward(join(root, 'missing.jsonl'), () => {
      calls += 1;
      return false;
    });
    expect(calls).toBe(0);
  });
});

describe('claude panel without live usage (resumed or compacted sessions)', () => {
  const now = new Date('2026-12-05T05:29:00Z');
  const isoAgo = (ms: number) => new Date(now.getTime() - ms).toISOString();

  // Shapes mirror Claude Code 2.1.337 transcripts and statusline payloads captured on 2026-12-05.
  const assistantLine = (at: string, usage: Record<string, unknown>) =>
    JSON.stringify({
      parentUuid: 'p',
      isSidechain: false,
      type: 'assistant',
      timestamp: at,
      uuid: `a-${at}`,
      message: { model: 'claude-fable-5-2', role: 'assistant', content: [{ type: 'text', text: 'ok' }], usage },
    });
  const userLine = (at: string, text: string) =>
    JSON.stringify({ parentUuid: 'p', isSidechain: false, type: 'user', timestamp: at, uuid: `u-${at}`, message: { role: 'user', content: text } });
  const metaLines = [
    JSON.stringify({ type: 'last-prompt', lastPrompt: 'go', sessionId: 's-resume' }),
    JSON.stringify({ type: 'cost-state', sessionId: 's-resume', totalCostUSD: 65.79 }),
  ];

  // Payload Claude Code sends after `--resume`, before the first request.
  const resumedPayload = (transcriptPath: string) => ({
    session_id: 's-resume',
    transcript_path: transcriptPath,
    cwd: '/tmp/work',
    model: { id: 'claude-fable-5-2', display_name: 'Fable 5.2' },
    context_window: {
      total_input_tokens: 0,
      total_output_tokens: 0,
      context_window_size: 1_000_000,
      current_usage: null,
      used_percentage: null,
      remaining_percentage: null,
    },
    prompt_cache: null,
    cost: { total_cost_usd: 65.79 },
  });

  const runEntry = entrypointMod.runCliStatuslineEntrypoint as unknown as (
    argv: readonly string[],
    deps?: Record<string, unknown>,
  ) => Promise<void>;

  async function renderClaude(root: string, payload: unknown): Promise<string> {
    const outputs: string[] = [];
    const savedClaudeCfg = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = join(root, 'claude-config');
    try {
      await runEntry(['claude'], {
        stdinText: JSON.stringify(payload),
        cacheDir: join(root, 'cache'),
        roots: [join(root, 'empty-projects')],
        writeStdout: (s: string) => outputs.push(s),
        spawnBackground: () => undefined,
        now,
      });
    } finally {
      if (savedClaudeCfg === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = savedClaudeCfg;
    }
    expect(outputs).toHaveLength(1);
    return stripAnsi(outputs[0]!).split('\n').find((line) => line.startsWith('Context')) ?? '';
  }

  it('prices the rebuild from the transcript on the first frame after a resume and after a compaction', async () => {
    const root = makeTempDir('pc-sl-recache-');
    const transcriptPath = join(root, 's-resume.jsonl');
    writeFileSync(
      transcriptPath,
      [
        userLine(isoAgo(9 * 3_600_000), 'start'),
        // Real transcripts open with large attachment lines (the first request sat 240–600 KB in).
        JSON.stringify({ type: 'attachment', isSidechain: false, timestamp: isoAgo(9 * 3_600_000), attachment: { content: 'あ'.repeat(100_000) } }),
        // The session's first request: the fixed overhead a compacted session pays again.
        assistantLine(isoAgo(9 * 3_600_000), {
          input_tokens: 2,
          cache_creation_input_tokens: 76_314,
          cache_read_input_tokens: 0,
          output_tokens: 300,
          cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 76_314 },
        }),
        // Long history keeps the first request out of the tail.
        userLine(isoAgo(5 * 3_600_000), 'x'.repeat(400_000)),
        assistantLine(isoAgo(2 * 3_600_000), {
          input_tokens: 2,
          cache_creation_input_tokens: 940,
          cache_read_input_tokens: 356_930,
          output_tokens: 120,
          cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 940 },
        }),
        // A cache-hit-only request refreshes the 1h TTL without writing anything.
        assistantLine(isoAgo(20 * 60_000), {
          input_tokens: 2,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 357_870,
          output_tokens: 40,
          cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 },
        }),
        ...metaLines,
      ].join('\n') + '\n',
    );

    const resumed = await renderClaude(root, resumedPayload(transcriptPath));
    expect(resumed).toContain('358k/1.0M');
    expect(resumed).toContain('cache 40m');
    expect(resumed).toContain('rebuild ≈$5.73');

    appendFileSync(
      transcriptPath,
      [
        JSON.stringify({
          parentUuid: null,
          logicalParentUuid: 'a-last',
          isSidechain: false,
          type: 'system',
          subtype: 'compact_boundary',
          content: 'Conversation compacted',
          isMeta: false,
          timestamp: isoAgo(5 * 60_000),
          uuid: 'boundary-1',
          level: 'info',
          compactMetadata: { trigger: 'auto', preTokens: 360_084, postTokens: 31_140, precomputed: true },
        }),
        userLine(isoAgo(5 * 60_000), `This session is being continued from a previous conversation. ${'s'.repeat(200_000)}`),
        JSON.stringify({
          parentUuid: 'u',
          isSidechain: false,
          type: 'system',
          subtype: 'informational',
          content: 'Compacted while idle, before the prompt cache expired',
          isMeta: false,
          timestamp: isoAgo(5 * 60_000),
          uuid: 'info-1',
          level: 'notice',
          tag: 'compacted_while_away',
        }),
        ...metaLines,
      ].join('\n') + '\n',
    );

    // Same resume-shaped payload, as in the reported screenshot (Context 0%).
    const compacted = await renderClaude(root, {
      ...resumedPayload(transcriptPath),
      context_window: { ...resumedPayload(transcriptPath).context_window, used_percentage: 0 },
    });
    expect(compacted).toContain('n/a');
    expect(compacted).toContain('≈107k/1.0M');
    expect(compacted).toContain('compacted');
    expect(compacted).toContain('rebuild ≈$1.72');
    expect(compacted).not.toContain('$5.73');

    // Payload Claude Code sends right after a compaction in a live process: the old cache is still
    // warm, but nothing says what the next request costs.
    const liveCompacted = await renderClaude(root, {
      ...resumedPayload(transcriptPath),
      prompt_cache: {
        warm: true,
        caching_observed: true,
        ttl: '1h',
        expires_at: Math.floor(now.getTime() / 1000) + 3_000,
        recache_tokens_if_cold: null,
      },
    });
    expect(liveCompacted).toContain('≈107k/1.0M');
    expect(liveCompacted).toContain('rebuild ≈$1.72');

    // Live usage from Claude Code always wins over the transcript.
    const live = await renderClaude(root, {
      ...resumedPayload(transcriptPath),
      context_window: {
        used_percentage: 30,
        context_window_size: 1_000_000,
        current_usage: { input_tokens: 2, cache_creation_input_tokens: 500, cache_read_input_tokens: 120_000 },
      },
      prompt_cache: {
        warm: true,
        caching_observed: true,
        ttl: '1h',
        expires_at: Math.floor(now.getTime() / 1000) + 3_000,
        recache_tokens_if_cold: 120_502,
      },
    });
    expect(live).toContain('121k/1.0M');
    expect(live).toContain('rebuild $1.93');
    expect(live).not.toContain('compacted');
  });

  it('shows tokens without a price when the transcript has no cache writes to infer the TTL from', async () => {
    const root = makeTempDir('pc-sl-recache-nottl-');
    const transcriptPath = join(root, 's-nottl.jsonl');
    writeFileSync(
      transcriptPath,
      [
        userLine(isoAgo(3_600_000), 'start'),
        assistantLine(isoAgo(3_600_000), {
          input_tokens: 2,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 50_000,
          output_tokens: 10,
        }),
      ].join('\n') + '\n',
    );
    const line = await renderClaude(root, resumedPayload(transcriptPath));
    expect(line).toContain('50k/1.0M');
    expect(line).not.toContain('rebuild');
    expect(line).not.toContain('cache ');
  });
});
