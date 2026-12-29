#!/usr/bin/env node
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';

import { runManagedChildCommand } from '../../../scripts/testing/process/managedChildLifecycle.mjs';
import {
  classifyVitestShardTermination,
  summarizeVitestShardOutcomes,
} from '../../../scripts/testing/vitestShardOutcomes.mjs';
import { resolveMaxOldSpaceSizeMb, upsertMaxOldSpaceSize } from './withNodeHeapLimit.mjs';

function parsePositiveInt(raw) {
  const parsed = Number.parseInt(String(raw ?? '').trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function resolveVitestShardCount(env, configPath = null) {
  const override = parsePositiveInt(env?.PIGGERCODE_CLI_VITEST_SHARDS);
  if (override !== null) return override;
  return typeof configPath === 'string' && basename(configPath) === 'vitest.config.ts' ? 64 : 8;
}

export function resolveVitestMaxWorkers(env, configPath = null) {
  if (typeof configPath !== 'string' || basename(configPath) !== 'vitest.config.ts') return null;
  return parsePositiveInt(env?.PIGGERCODE_CLI_VITEST_MAX_WORKERS) ?? 2;
}

export function resolveVitestWorkerArgs(env, configPath = null) {
  const maxWorkers = resolveVitestMaxWorkers(env, configPath);
  return maxWorkers === null ? [] : ['--maxWorkers', String(maxWorkers)];
}

export function resolveVitestShardRange(env, shardCount) {
  const part = parsePositiveInt(env?.PIGGERCODE_CLI_VITEST_PART);
  const parts = parsePositiveInt(env?.PIGGERCODE_CLI_VITEST_PARTS);
  if (part === null || parts === null || part > parts || parts > shardCount) {
    return { start: 1, end: shardCount, part: 1, parts: 1 };
  }
  const start = Math.floor(((part - 1) * shardCount) / parts) + 1;
  const end = Math.floor((part * shardCount) / parts);
  return { start, end, part, parts };
}

/** Files that take too much memory or time beside others: the shards leave them out, and each runs whole in a process of its own. */
const ISOLATED_UNIT_TEST_FILES = [
  'src/daemon/service/cli.test.ts',
  'src/api/machine/rpcHandlers.sessionHandoff.test.ts',
  'src/backends/codex/appServer/runtime.test.ts',
  'src/api/session/sessionClient.ephemeralSendOutcome.test.ts',
  'src/agent/runtime/process/killProcessTree.test.ts',
  'src/agent/acp/__tests__/AcpBackend.dispose.killsProcessTree.test.ts',
  'src/capabilities/probes/acpProbe.processTreeCleanup.test.ts',
  'src/backends/claude/sdk/query.signalCleanup.test.ts',
  'src/backends/codex/appServer/client/createCodexAppServerClient.test.ts',
  'src/daemon/processRunState.test.ts',
  'src/cli/commands/daemon.startSyncOwnership.test.ts',
  'src/api/session/sessionClient.durableMutationOutbox.test.ts',
  'src/agent/executionRuns/runtime/runEphemeralExecutionRunTextPrompt.test.ts',
];

export function resolveVitestIsolationPlan(configPath, { part = 1, parts = 1 } = {}) {
  if (typeof configPath !== 'string' || basename(configPath) !== 'vitest.config.ts') {
    return { shardExcludes: [], runs: [] };
  }
  return {
    shardExcludes: ISOLATED_UNIT_TEST_FILES,
    runs: ISOLATED_UNIT_TEST_FILES.filter((_, index) => index % parts === part - 1),
  };
}

export function resolveVitestIsolatedRunArgs(file, configPath, workerArgs) {
  return ['run', '--config', configPath, file, ...workerArgs];
}

export function resolveVitestConfigPath(argv) {
  const idx = argv.indexOf('--config');
  if (idx === -1) return null;
  const value = argv[idx + 1];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function spawnVitest({ args, nodeOptions }) {
  return runManagedChildCommand({
    command: 'vitest',
    args,
    spawnOptions: {
      env: {
        ...process.env,
        NODE_OPTIONS: nodeOptions,
      },
      stdio: 'inherit',
      shell: process.platform === 'win32',
    },
    cleanupPollMs: 25,
    signalCleanupGraceMs: 0,
    exitCleanupGraceMs: 1_000,
    parentWatchdogPollMs: Number.parseInt(process.env.PIGGERCODE_TEST_PARENT_WATCHDOG_MS ?? '1000', 10),
  });
}

export async function runCliVitestShardRuns({ shardCount, startShard = 1, endShard = shardCount, runShard }) {
  const outcomes = [];
  let aborted = false;

  for (let shard = startShard; shard <= endShard; shard += 1) {
    if (aborted) {
      outcomes.push({ outcome: 'unexecuted', shard, fileCount: 1, exitCode: null, signal: null });
      continue;
    }

    const result = await runShard({ shard });
    if (!result.ok) throw result.error;
    const termination = classifyVitestShardTermination(result);
    outcomes.push({ ...termination, shard, fileCount: 1 });
    aborted = termination.outcome === 'aborted';
  }

  return outcomes;
}

async function main(argv) {
  const configPath = resolveVitestConfigPath(argv);
  if (!configPath) {
    // eslint-disable-next-line no-console
    console.error('Usage: node scripts/runVitestShards.mjs --config <vitest.config.ts>');
    process.exit(1);
  }

  const shardCount = resolveVitestShardCount(process.env, configPath);
  const workerArgs = resolveVitestWorkerArgs(process.env, configPath);
  const shardRange = resolveVitestShardRange(process.env, shardCount);
  const isolationPlan = resolveVitestIsolationPlan(configPath, shardRange);
  const sizeMb = resolveMaxOldSpaceSizeMb(process.env);
  const nodeOptions = upsertMaxOldSpaceSize(process.env.NODE_OPTIONS, sizeMb);

  const shardOutcomes = await runCliVitestShardRuns({
    shardCount,
    startShard: shardRange.start,
    endShard: shardRange.end,
    runShard: ({ shard }) => {
      // eslint-disable-next-line no-console
      console.log(`[vitest] shard ${shard}/${shardCount}`);
      return spawnVitest({
        args: [
          'run',
          '--config',
          configPath,
          '--shard',
          `${shard}/${shardCount}`,
          ...workerArgs,
          ...isolationPlan.shardExcludes.flatMap((exclude) => ['--exclude', exclude]),
        ],
        nodeOptions,
      });
    },
  });
  const shardSummary = summarizeVitestShardOutcomes({ shardCount, outcomes: shardOutcomes });
  for (const line of shardSummary.lines) {
    // eslint-disable-next-line no-console
    console.log(line);
  }
  if (shardSummary.abortedShard) {
    process.exit(shardSummary.exitCode);
    return;
  }

  const isolatedOutcomes = await runCliVitestShardRuns({
    shardCount: isolationPlan.runs.length,
    runShard: ({ shard }) => {
      const file = isolationPlan.runs[shard - 1];
      // eslint-disable-next-line no-console
      console.log(`[vitest] isolated ${file}`);
      return spawnVitest({ args: resolveVitestIsolatedRunArgs(file, configPath, workerArgs), nodeOptions });
    },
  });
  const isolatedSummary = summarizeVitestShardOutcomes({
    shardCount: isolationPlan.runs.length,
    outcomes: isolatedOutcomes,
    unitLabel: 'isolated run',
  });
  for (const line of isolatedSummary.lines) {
    // eslint-disable-next-line no-console
    console.log(line);
  }

  const exitCode = shardSummary.exitCode || isolatedSummary.exitCode;
  if (exitCode !== 0) process.exit(exitCode);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // eslint-disable-next-line no-void
  void main(process.argv);
}
