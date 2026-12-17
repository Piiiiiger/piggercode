import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  buildPosixShellCommand,
  buildPosixShellEnvironmentAssignments,
} from '@/utils/posixShellCommand';

import { readPositiveIntegerEnv } from './env';

/**
 * The most bytes of command arguments sent to tmux directly; a longer command goes through a script file.
 * tmux's client refuses a command over one 16,384-byte protocol message ("command too long"). The rest of that
 * message is left for its header and for what `executeTmuxCommand` and index retries add after the measurement.
 */
const TMUX_INLINE_SPAWN_MAX_BYTES = 16_000;
const INLINE_SPAWN_MAX_CHARS_ENV = 'PIGGERCODE_CLI_TMUX_INLINE_SPAWN_MAX_CHARS';

/** The environment variable can only lower the limit: tmux would refuse anything above it. */
export function resolveTmuxInlineSpawnMaxBytes(): number {
  return Math.min(
    readPositiveIntegerEnv(INLINE_SPAWN_MAX_CHARS_ENV, TMUX_INLINE_SPAWN_MAX_BYTES),
    TMUX_INLINE_SPAWN_MAX_BYTES,
  );
}

export function measureTmuxCommandArgsLength(args: readonly string[]): number {
  return args.reduce((total, arg) => total + Buffer.byteLength(arg, 'utf8') + 1, 0);
}

export function buildTmuxSpawnScriptCommand(scriptPath: string): string {
  return buildPosixShellCommand(['/bin/sh', scriptPath]);
}

export async function writeTmuxSpawnScript(
  command: string,
  env: Readonly<Record<string, string>>,
): Promise<string> {
  const scriptDir = await mkdtemp(join(tmpdir(), 'happier-tmux-spawn-'));
  await chmod(scriptDir, 0o700);
  const scriptPath = join(scriptDir, 'spawn.sh');
  const envAssignments = buildPosixShellEnvironmentAssignments(env);
  const exportLine = envAssignments.length > 0 ? `export ${envAssignments}\n` : '';
  const script = [
    '#!/bin/sh',
    'script_dir=${0%/*}',
    'rm -f "$0"',
    'rmdir "$script_dir" 2>/dev/null || true',
    exportLine.trimEnd(),
    `exec ${command}`,
    '',
  ].filter((line) => line.length > 0).join('\n');

  await writeFile(scriptPath, script, { mode: 0o600 });
  await chmod(scriptPath, 0o600);
  return scriptPath;
}

export async function removeTmuxSpawnScript(scriptPath: string): Promise<void> {
  await rm(dirname(scriptPath), { force: true, recursive: true });
}
