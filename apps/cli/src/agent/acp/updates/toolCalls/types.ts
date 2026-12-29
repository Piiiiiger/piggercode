export type AcpToolCallStatus = 'pending' | 'in_progress' | 'completed' | 'failed' | 'cancelled';

export type AcpToolCallSnapshot = Readonly<{
  toolCallId: string;
  title?: string | null;
  kind?: string | null;
  status?: AcpToolCallStatus | null;
  rawInput?: unknown;
  rawOutput?: unknown;
  content?: unknown[] | null;
  locations?: unknown[] | null;
  _meta?: Record<string, unknown> | null;
  [key: string]: unknown;
}>;

export type AcpToolCallPublication = Readonly<{
  callId: string;
  toolName: string;
  snapshot: AcpToolCallSnapshot;
  revision: number;
  startedAt: number;
  updatedAt: number;
}>;

export type AcpToolResultPublication = Readonly<{
  callId: string;
  toolName: string;
  snapshot: AcpToolCallSnapshot;
  value: unknown;
  isError?: boolean;
}>;

export type AcpToolCallCloseReason = 'terminal' | 'timeout' | 'cancelled' | 'abandoned';
