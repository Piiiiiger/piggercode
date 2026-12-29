import type { TmuxSessionIdentifier } from './types';

/** Validation error for tmux session identifiers */
export class TmuxSessionIdentifierError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TmuxSessionIdentifierError';
  }
}

// Helper to parse tmux session identifier from string with validation
export function parseTmuxSessionIdentifier(identifier: string): TmuxSessionIdentifier {
  if (!identifier || typeof identifier !== 'string') {
    throw new TmuxSessionIdentifierError('Session identifier must be a non-empty string');
  }

  // Format: session:window or session:window.pane or just session
  const parts = identifier.split(':');
  if (parts.length === 0 || !parts[0]) {
    throw new TmuxSessionIdentifierError('Invalid session identifier: missing session name');
  }

  const result: TmuxSessionIdentifier = {
    session: parts[0].trim().replace(/^=/, ''),
  };

  // Validate session name for our identifier format.
  // Allow spaces, since tmux sessions can be user-named with spaces.
  // Disallow characters that would make our identifier ambiguous (e.g. ':' separator).
  if (!/^[a-zA-Z0-9._ -]+$/.test(result.session)) {
    throw new TmuxSessionIdentifierError(
      `Invalid session name: "${result.session}". Only alphanumeric characters, spaces, dots, hyphens, and underscores are allowed.`,
    );
  }

  if (parts.length > 1) {
    const windowAndPane = parts[1].split('.');
    result.window = windowAndPane[0]?.trim();

    if (result.window && !/^(?:[a-zA-Z0-9._ -]+|@\d+)$/.test(result.window)) {
      throw new TmuxSessionIdentifierError(
        `Invalid window name: "${result.window}". Only alphanumeric characters, spaces, dots, hyphens, and underscores are allowed.`,
      );
    }

    if (windowAndPane.length > 1) {
      result.pane = windowAndPane[1]?.trim();
      if (result.pane && !/^[0-9]+$/.test(result.pane)) {
        throw new TmuxSessionIdentifierError(
          `Invalid pane identifier: "${result.pane}". Only numeric values are allowed.`,
        );
      }
    }
  }

  return result;
}

// Helper to format tmux session identifier to string
export function formatTmuxSessionIdentifier(
  identifier: TmuxSessionIdentifier,
  options?: Readonly<{ exactSession?: boolean }>,
): string {
  if (!identifier.session) {
    throw new TmuxSessionIdentifierError('Session identifier must have a session name');
  }

  let result = options?.exactSession ? `=${identifier.session}` : identifier.session;
  if (identifier.window) {
    result += `:${identifier.window}`;
    if (identifier.pane) {
      result += `.${identifier.pane}`;
    }
  }
  return result;
}
