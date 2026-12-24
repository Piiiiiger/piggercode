import { spawn } from 'node:child_process';

import { resolveWindowsCommandInvocation } from '@piggercode/cli-common/process';

import { killProcessTree } from '@/agent/runtime/process/killProcessTree';

/** A model as `agy models` lists it: `gemini-4-neon-high`, `Gemini 4 Neon (High)`. */
export type AgyListedModel = Readonly<{ id: string; name: string }>;

const STDOUT_MAX_BYTES = 256 * 1024;

/** `<id>\t<name>`, or the two as aligned columns. */
const LISTED_MODEL = /^([a-z0-9._/:+~][a-z0-9._/:+~-]*)(?:\t+|\s{2,})(.+?)\s*$/i;

function readListedModels(stdout: string): readonly AgyListedModel[] | null {
  const byId = new Map<string, AgyListedModel>();
  for (const line of stdout.split(/[\r\n]+/)) {
    const [, id, label] = line.trim().match(LISTED_MODEL) ?? [];
    const name = label?.replace(/(?:\s*\((?:current|default)\))+$/iu, '').trim();
    if (id && name && !byId.has(id)) byId.set(id, { id, name });
  }
  return byId.size > 0 ? [...byId.values()] : null;
}

/**
 * Runs agy's `models` command, which sends no prompt, and reads what it lists; null when it failed, took longer than
 * `timeoutMs`, or listed none.
 */
export async function listAgyModels(params: Readonly<{
  command: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
}>): Promise<readonly AgyListedModel[] | null> {
  return await new Promise((resolve) => {
    const invocation = resolveWindowsCommandInvocation({
      command: params.command,
      args: params.args,
      env: params.env,
      resolveCommandOnPath: true,
    });
    const child = spawn(invocation.command, invocation.args, {
      cwd: params.cwd,
      env: { ...params.env, CI: '1' },
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      windowsVerbatimArguments: invocation.windowsVerbatimArguments,
    });

    let stdout = '';
    let settled = false;
    const finish = (result: readonly AgyListedModel[] | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const giveUp = () => {
      if (process.platform === 'win32') void killProcessTree(child, { graceMs: 250 }).catch(() => undefined);
      else child.kill('SIGKILL');
      finish(null);
    };
    const timer = setTimeout(giveUp, params.timeoutMs);

    child.on('error', () => finish(null));
    child.stdout.on('data', (chunk: Buffer) => {
      if (settled) return;
      stdout += chunk.toString('utf8');
      if (stdout.length > STDOUT_MAX_BYTES) giveUp();
    });
    child.on('close', (code) => finish(code === 0 ? readListedModels(stdout) : null));
  });
}
