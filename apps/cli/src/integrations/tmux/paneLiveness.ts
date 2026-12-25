import type { TerminalHostLiveness } from '../terminalHost/_types';
import type { TmuxCommandResult } from './types';

export type TmuxPaneLivenessExecutor = (args: readonly string[]) => Promise<TmuxCommandResult | null>;

function isExactTmuxTargetAbsent(stderr: string): boolean {
  const message = stderr.trim();
  return /^error connecting to .+ \(no such file or directory\)$/i.test(message)
    || /^no server running on .+$/i.test(message)
    || /^(?:can't|can not) find (?:session|window|pane): .+$/i.test(message);
}

function livenessOfFailure(result: TmuxCommandResult | null): TerminalHostLiveness {
  return result && !result.timedOut && isExactTmuxTargetAbsent(result.stderr) ? 'dead' : 'inconclusive';
}

export async function evaluateTmuxPaneLiveness(params: Readonly<{
  executor: TmuxPaneLivenessExecutor;
  target: string;
}>): Promise<TerminalHostLiveness> {
  // display-message may return the session's current pane for a missing window.
  // Resolve existence first; a successful format expansion is not ownership proof.
  const target = await params.executor(['has-session', '-t', params.target]);
  if (!target || target.timedOut || target.returncode !== 0) return livenessOfFailure(target);

  const pane = await params.executor(['display-message', '-p', '-t', params.target, '#{pane_dead}']);
  if (!pane || pane.timedOut || pane.returncode !== 0) return livenessOfFailure(pane);
  switch (pane.stdout.trim()) {
    case '0': return 'alive';
    case '1': return 'dead';
    default: return 'inconclusive';
  }
}
