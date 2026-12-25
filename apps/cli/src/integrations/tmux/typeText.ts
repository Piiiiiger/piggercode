import type { TmuxCommandResult } from './types';

export type TmuxCommandExecutor = (
  args: readonly string[],
  options?: Readonly<{ stdin?: string; timeoutMs?: number }>,
) => Promise<TmuxCommandResult | null>;

export type TmuxNativePasteTextResult =
  | Readonly<{ success: true }>
  | Readonly<{
    success: false;
    reason: 'load_failed' | 'paste_failed' | 'submit_failed' | 'timeout';
    /** Whether the text can be in the pane already: only with `none` is it safe to paste it again. */
    duplicateRisk: 'none' | 'possible' | 'likely';
  }>;

function waitFor(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

async function runTmux(
  executor: TmuxCommandExecutor,
  args: readonly string[],
  options?: Readonly<{ stdin?: string }>,
): Promise<'success' | 'failed' | 'timeout'> {
  const result = await executor(args, options);
  if (result?.timedOut) return 'timeout';
  return result !== null && result.returncode === 0 ? 'success' : 'failed';
}

/** Pastes `text` into the pane and presses Enter. */
export async function pasteTextViaTmuxBuffer(params: Readonly<{
  executor: TmuxCommandExecutor;
  target: string;
  text: string;
  bufferName: string;
  submitDelayMs: number;
}>): Promise<TmuxNativePasteTextResult> {
  const { executor, target, bufferName } = params;

  const loaded = await runTmux(executor, ['load-buffer', '-b', bufferName, '-'], {
    stdin: params.text.replace(/\r\n?/g, '\n'),
  });
  if (loaded !== 'success') {
    return {
      success: false,
      reason: loaded === 'timeout' ? 'timeout' : 'load_failed',
      duplicateRisk: 'none',
    };
  }

  const pasted = await runTmux(executor, ['paste-buffer', '-p', '-r', '-d', '-b', bufferName, '-t', target]);
  if (pasted !== 'success') {
    // `-d` removes the buffer only with a finished paste.
    await runTmux(executor, ['delete-buffer', '-b', bufferName]);
    return {
      success: false,
      reason: pasted === 'timeout' ? 'timeout' : 'paste_failed',
      duplicateRisk: pasted === 'timeout' ? 'possible' : 'none',
    };
  }

  if (params.submitDelayMs > 0) await waitFor(params.submitDelayMs);

  const submitted = await runTmux(executor, ['send-keys', '-t', target, 'C-m']);
  if (submitted !== 'success') {
    return {
      success: false,
      reason: submitted === 'timeout' ? 'timeout' : 'submit_failed',
      duplicateRisk: submitted === 'timeout' ? 'likely' : 'possible',
    };
  }
  return { success: true };
}
