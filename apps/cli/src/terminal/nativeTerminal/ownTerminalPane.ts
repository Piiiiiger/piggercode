import type { TerminalControlCapture } from '@piggercode/agents';
import { TmuxUtilities } from '@/integrations/tmux';
import { createTmuxPromptBufferName } from '@/integrations/tmux/adapter';
import { createTmuxTerminalControlPort } from '@/integrations/tmux/control';
import { resolveTmuxPromptSubmitDelayMs } from '@/integrations/tmux/env';
import { pasteTextViaTmuxBuffer, type TmuxCommandExecutor, type TmuxNativePasteTextResult } from '@/integrations/tmux/typeText';

export type OwnTerminalPane = Readonly<{
  /** The pane's current screen with its colours (SGR escapes) kept; null when tmux did not give it. */
  readScreen: () => Promise<string | null>;
  /** Full pane capture including cursor position when available; null when tmux did not give it. */
  readCapture?: () => Promise<TerminalControlCapture | null>;
  /** Pastes `text` and presses Enter. After a failure without `duplicateRisk` nothing of it is in the pane: it can be entered again. */
  typeLine: (text: string) => Promise<TmuxNativePasteTextResult>;
  /** Presses Escape; true when it reached the pane. */
  pressEscape: () => Promise<boolean>;
  /**
   * Empties the visible screen (its text moves into the scrollback) and the window title, so what the pane shows
   * next comes from the CLI started next; true when both worked.
   */
  clear: () => Promise<boolean>;
}>;

/**
 * The tmux pane this runner runs in (the runner is the pane's process: `TMUX` names its server and `TMUX_PANE` the
 * pane), or null when the runner is not in tmux. Reading and typing go through tmux's terminal control port.
 */
export function createOwnTerminalPane(params: Readonly<{
  env?: NodeJS.ProcessEnv;
  /** The tmux command runner (replaced in tests). */
  executor?: TmuxCommandExecutor;
}> = {}): OwnTerminalPane | null {
  const env = params.env ?? process.env;
  const target = env.TMUX_PANE;
  if (!target || !env.TMUX) return null;
  const tmux = new TmuxUtilities();
  const executor: TmuxCommandExecutor = params.executor ?? ((args, options) => tmux.executeTmuxCommand(
    [...args], undefined, undefined, undefined, undefined, options?.stdin, options,
  ));
  const port = createTmuxTerminalControlPort({ target, executor });
  return {
    readScreen: async () => {
      const result = await port.captureScreen({ includeCursor: false });
      return result.status === 'captured' ? result.capture.styledText ?? result.capture.text : null;
    },
    readCapture: async () => {
      const result = await port.captureScreen();
      return result.status === 'captured' ? result.capture : null;
    },
    // Typed instead, Codex (0.180.0) would take an Enter so soon after the text for a line break in it.
    typeLine: async (text) => pasteTextViaTmuxBuffer({
      executor,
      target,
      text,
      bufferName: createTmuxPromptBufferName(),
      submitDelayMs: resolveTmuxPromptSubmitDelayMs(),
    }),
    pressEscape: async () => (await port.sendSpecialKey('Escape')).status === 'sent',
    clear: async () => {
      const screen = await executor(['send-keys', '-R', '-t', target]);
      const title = await executor(['select-pane', '-t', target, '-T', '']);
      return screen?.returncode === 0 && title?.returncode === 0;
    },
  };
}
