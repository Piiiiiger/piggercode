export interface TmuxCommandResult {
  returncode: number;
  stdout: string;
  stderr: string;
  command: string[];
  timedOut?: boolean;
}

// Strongly typed tmux session identifier with validation
export interface TmuxSessionIdentifier {
  session: string;
  window?: string;
  pane?: string;
}
