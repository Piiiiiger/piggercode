export type TerminalHostKind = 'tmux' | 'zellij' | 'herdr' | 'windows_console';

export type TerminalControlCapture = Readonly<{
  /** Canonical screen text with ANSI/control sequences stripped. */
  text: string;
  /**
   * Raw capture with SGR styling preserved, when the host can produce one: only the style tells a
   * dim suggestion in an empty input box from a typed draft.
   */
  styledText?: string;
  /** Zero-based terminal cursor position when the host can report it. */
  cursor?: Readonly<{ x: number; y: number }>;
  capturedAtMs: number;
  hostKind: TerminalHostKind;
}>;

export type TerminalControlSendFailureReason = 'host_unreachable' | 'timeout';

export type TerminalControlSendResult =
  | Readonly<{ status: 'sent'; at: number }>
  | Readonly<{ status: 'host_dead'; recoverable: boolean }>
  | Readonly<{ status: 'failed'; reason: TerminalControlSendFailureReason; detail?: string }>;

export type TerminalControlCaptureResult =
  | Readonly<{ status: 'captured'; capture: TerminalControlCapture }>
  | Readonly<{ status: 'host_dead'; recoverable: boolean }>
  | Readonly<{ status: 'failed'; reason: TerminalControlSendFailureReason; detail?: string }>;
