import { spawn } from 'node:child_process';


import { isTmuxAvailable, normalizeExitCode, prepareTmuxClientProcess, resolveTmuxCommandTimeoutMs } from '@/integrations/tmux';
import { logger } from '@/ui/logger';

import { createTerminalAttachPlan } from './terminalAttachPlan';
import { createTmuxSingleWindowAttachPlan } from './tmuxSingleWindowAttachPlan';
import type { TerminalAttachmentInfo } from './terminalAttachmentInfo';
import { fail } from '@piggercode/cli-common/output';

function spawnTmux(params: {
  args: string[];
  env: NodeJS.ProcessEnv;
  stdio: 'inherit' | 'ignore';
  spawnProcess?: typeof spawn;
  timeoutMs?: number;
}): Promise<number> {
  const spawnProcess = params.spawnProcess ?? spawn;
  return new Promise((resolve) => {
    // Match `TmuxUtilities.clientArgs`: `-u` keeps tmux in UTF-8 mode even when the daemon
    // started under systemd/launchd/cron with `LANG=C` or no locale environment.
    const clientProcess = prepareTmuxClientProcess(params.env);
    const child = spawnProcess('tmux', ['-u', ...params.args], {
      stdio: params.stdio,
      cwd: clientProcess.cwd,
      env: clientProcess.env,
      shell: false,
    });

    let settled = false;
    let timer: NodeJS.Timeout | null = null;
    const finish = (code: number): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(code);
    };

    if (params.stdio === 'ignore' && typeof params.timeoutMs === 'number' && params.timeoutMs > 0) {
      timer = setTimeout(() => {
        if (settled) return;
        logger.infoFile('[TERMINAL ATTACH] tmux setup command timed out', {
          args: params.args,
          timeoutMs: params.timeoutMs,
        });
        try {
          child.kill('SIGKILL');
        } catch {
          // Ignore if already exited.
        }
        finish(1);
      }, params.timeoutMs);
      timer.unref?.();
    }

    child.once('error', () => finish(1));
    child.once('exit', (code) => finish(normalizeExitCode(code)));
  });
}

/** How someone leaves a joined terminal without ending its session, as the command line says it. */
export const LEAVE_TERMINAL_KEYS = 'Ctrl-B, then D (Ctrl-B twice if your own tmux uses it too)';

type SpawnTmuxFn = (params: {
  args: string[];
  env: NodeJS.ProcessEnv;
  stdio: 'inherit' | 'ignore';
}) => Promise<number>;

export async function runTmuxAttach(params: {
  sessionId: string;
  terminal: NonNullable<TerminalAttachmentInfo['terminal']>;
  refreshRemoteControl?: boolean;
}, deps?: Readonly<{
  isTmuxAvailableFn?: typeof isTmuxAvailable;
  spawnTmuxFn?: SpawnTmuxFn;
  spawnProcessFn?: typeof spawn;
  insideTmux?: boolean;
  currentTmuxSocketPath?: string | null;
  processId?: number;
  nowMs?: number;
  setupCommandTimeoutMs?: number;
}>): Promise<number> {
  const isTmuxAvailableFn = deps?.isTmuxAvailableFn ?? isTmuxAvailable;
  if (!(await isTmuxAvailableFn())) {
    console.error(fail('tmux is not available on this machine.'));
    return 1;
  }

  const insideTmux = deps?.insideTmux ?? Boolean(process.env.TMUX);
  const currentTmuxSocketPath = deps && Object.prototype.hasOwnProperty.call(deps, 'currentTmuxSocketPath')
    ? deps.currentTmuxSocketPath
    : typeof process.env.TMUX === 'string'
      ? process.env.TMUX.split(',')[0]?.trim() || null
      : null;
  const plan = createTerminalAttachPlan({
    terminal: params.terminal,
    insideTmux,
    currentTmuxSocketPath,
  });

  if (plan.type === 'not-attachable') {
    console.error(fail(plan.reason));
    return 1;
  }
  if (plan.type !== 'tmux') {
    console.error(fail('Session does not use tmux attach.'));
    return 1;
  }

  const env: NodeJS.ProcessEnv = { ...process.env, ...plan.tmuxCommandEnv };
  if (plan.shouldUnsetTmuxEnv) {
    delete env.TMUX;
    delete env.TMUX_PANE;
  }
  const setupTimeoutMs = deps?.setupCommandTimeoutMs ?? resolveTmuxCommandTimeoutMs();
  const spawnTmuxFn: SpawnTmuxFn =
    deps?.spawnTmuxFn
    ?? ((call) => spawnTmux({
      ...call,
      spawnProcess: deps?.spawnProcessFn,
      ...(call.stdio === 'ignore' ? { timeoutMs: setupTimeoutMs } : {}),
    }));

  const selectExit = await spawnTmuxFn({
    args: plan.selectWindowArgs,
    env,
    stdio: 'ignore',
  });

  if (selectExit !== 0) {
    console.error(fail(`Failed to select tmux window (${plan.target}).`));
    return selectExit;
  }

  if (params.refreshRemoteControl === true) {
    await spawnTmuxFn({
      args: ['send-keys', '-t', plan.target, 'C-l'],
      env,
      stdio: 'ignore',
    });
  }

  if (!plan.shouldAttach) return 0;

  const singleWindowAttachPlan = createTmuxSingleWindowAttachPlan({
    sessionId: params.sessionId,
    target: plan.target,
    processId: deps?.processId,
    nowMs: deps?.nowMs,
  });

  const createExit = await spawnTmuxFn({ args: singleWindowAttachPlan.createSessionArgs, env, stdio: 'ignore' });
  if (createExit !== 0) return createExit;
  // A status line that stays, or a wheel that does not scroll, is no reason to refuse the attach.
  await spawnTmuxFn({ args: singleWindowAttachPlan.viewSessionOptionsArgs, env, stdio: 'ignore' });

  const linkExit = await spawnTmuxFn({ args: singleWindowAttachPlan.linkWindowArgs, env, stdio: 'ignore' });
  if (linkExit !== 0) {
    await spawnTmuxFn({ args: singleWindowAttachPlan.cleanupSessionArgs, env, stdio: 'ignore' });
    return linkExit;
  }

  const killPlaceholderExit = await spawnTmuxFn({ args: singleWindowAttachPlan.killPlaceholderWindowArgs, env, stdio: 'ignore' });
  if (killPlaceholderExit !== 0) {
    await spawnTmuxFn({ args: singleWindowAttachPlan.cleanupSessionArgs, env, stdio: 'ignore' });
    return killPlaceholderExit;
  }

  const viewOptionsExit = await spawnTmuxFn({ args: singleWindowAttachPlan.viewOptionsArgs, env, stdio: 'ignore' });
  if (viewOptionsExit !== 0) {
    // The view still works: copies stay on the session's machine and an empty scroll-back can hold it until Escape.
    logger.infoFile('[TERMINAL ATTACH] tmux view options were not applied', { target: plan.target, exitCode: viewOptionsExit });
  }

  const attachExit = await spawnTmuxFn({ args: singleWindowAttachPlan.attachSessionArgs, env, stdio: 'inherit' });
  await spawnTmuxFn({ args: singleWindowAttachPlan.cleanupSessionArgs, env, stdio: 'ignore' });
  return attachExit;
}
