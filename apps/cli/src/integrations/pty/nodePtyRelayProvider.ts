import { spawn as spawnChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process';

import {
  resolveWindowsCommandInvocation,
  type CommandInvocation,
} from '@piggercode/cli-common/process';

import { resolveCliRuntimeAssetPath } from '@/runtime/assets/resolveCliRuntimeAssetPath';
import { resolveJavaScriptRuntimeExecutable } from '@/runtime/js/resolveJavaScriptRuntimeExecutable';

import type { PtyProvider, PtySpawnParams } from './ptyProvider';
import { createRelayPtyProcess } from './relayPtyProcess';

type NodeRelaySpawnProcess = (
  command: string,
  args: readonly string[],
  options: Readonly<{
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    stdio: 'pipe';
    windowsHide: true;
    windowsVerbatimArguments?: boolean;
  }>,
) => ChildProcessWithoutNullStreams;

function normalizeArgs(args: string[] | string): string[] {
  return Array.isArray(args) ? [...args] : [String(args)];
}

function resolveArgsKind(args: string[] | string): 'array' | 'string' {
  return Array.isArray(args) ? 'array' : 'string';
}

function normalizeDimensionEnvValue(value: unknown): string | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 1
    ? String(Math.trunc(value))
    : undefined;
}

export function buildNodePtyRelaySpawnCommand(params: Readonly<{
  nodeExecutable: string;
  relayScriptPath: string;
  file: string;
  args: string[] | string;
}>): Readonly<{ command: string; args: readonly string[] }> {
  const argsKind = resolveArgsKind(params.args);
  return {
    command: params.nodeExecutable,
    args: [params.relayScriptPath, '--args-kind', argsKind, '--', params.file, ...normalizeArgs(params.args)],
  };
}

export function createNodePtyRelayProvider(params?: Readonly<{
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  currentExecPath?: string | null;
  relayScriptPath?: string | null;
  resolveNodeExecutable?: () => string | null;
  spawnProcess?: NodeRelaySpawnProcess;
  resolveCommandInvocation?: typeof resolveWindowsCommandInvocation;
}>): PtyProvider {
  const platform = params?.platform ?? process.platform;
  const env = params?.env ?? process.env;
  const resolveNodeExecutable = params?.resolveNodeExecutable ?? (() => resolveJavaScriptRuntimeExecutable({
    isBunRuntime: true,
    processEnv: env,
    currentExecPath: params?.currentExecPath ?? process.execPath,
  }));

  const relayScriptPath =
    typeof params?.relayScriptPath === 'string' && params.relayScriptPath.trim().length > 0
      ? params.relayScriptPath
      : resolveCliRuntimeAssetPath('scripts', 'node_pty_relay.cjs');
  const spawnProcess = params?.spawnProcess ?? ((command, args, options) =>
    spawnChildProcess(command, [...args], options));
  const resolveCommandInvocation = params?.resolveCommandInvocation ?? resolveWindowsCommandInvocation;

  return {
    spawn: (spawnParams: PtySpawnParams) => {
      // Looked for at each terminal: PiggerCode's own Node arrives with the first session, which can be later.
      const nodeExecutable = resolveNodeExecutable();
      if (!nodeExecutable) throw new Error('terminal_pty_provider_missing');
      const relayInvocation = buildNodePtyRelaySpawnCommand({
        nodeExecutable,
        relayScriptPath,
        file: spawnParams.file,
        args: spawnParams.args,
      });
      const invocation: CommandInvocation = resolveCommandInvocation({
        command: relayInvocation.command,
        args: relayInvocation.args,
        env: spawnParams.options.env,
      });
      const relayEnv: NodeJS.ProcessEnv = {
        ...(spawnParams.options.env ?? env),
        ...(platform !== 'win32' && spawnParams.options.name ? { TERM: spawnParams.options.name } : {}),
        PIGGERCODE_NODE_PTY_RELAY_COLS: normalizeDimensionEnvValue(spawnParams.options.cols),
        PIGGERCODE_NODE_PTY_RELAY_ROWS: normalizeDimensionEnvValue(spawnParams.options.rows),
      };
      const child = spawnProcess(invocation.command, invocation.args, {
        cwd: spawnParams.options.cwd,
        env: relayEnv,
        stdio: 'pipe',
        windowsHide: true,
        ...(invocation.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      });
      return createRelayPtyProcess(child, { redraws: platform !== 'win32' });
    },
  };
}
