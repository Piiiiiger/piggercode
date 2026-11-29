import {
  AgyAccountAssignmentV1Schema,
  TerminalAccountAssignmentV1Schema,
  type AgyAccountAssignmentV1,
  type TerminalAccountAssignmentV1,
} from '@piggercode/protocol';

export const PIGGERCODE_SESSION_AGY_ACCOUNT_ASSIGNMENT_ENV_KEY =
  'PIGGERCODE_SESSION_AGY_ACCOUNT_ASSIGNMENT_V1_JSON' as const;

export const PIGGERCODE_SESSION_TERMINAL_ACCOUNT_ASSIGNMENT_ENV_KEY =
  'PIGGERCODE_SESSION_TERMINAL_ACCOUNT_ASSIGNMENT_V1_JSON' as const;

export const PIGGERCODE_SESSION_CONNECTED_SERVICES_UPDATED_AT_ENV_KEY =
  'PIGGERCODE_SESSION_CONNECTED_SERVICES_UPDATED_AT' as const;

export function serializeSessionAgyAccountAssignmentForEnv(value: unknown): string | null {
  const parsed = AgyAccountAssignmentV1Schema.safeParse(value);
  return parsed.success ? JSON.stringify(parsed.data) : null;
}

export function parseSessionAgyAccountAssignmentJson(raw: string | null): AgyAccountAssignmentV1 | null {
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw);
    const validated = AgyAccountAssignmentV1Schema.safeParse(parsed);
    return validated.success ? validated.data : null;
  } catch {
    return null;
  }
}

export function serializeSessionTerminalAccountAssignmentForEnv(value: unknown): string | null {
  const parsed = TerminalAccountAssignmentV1Schema.safeParse(value);
  return parsed.success ? JSON.stringify(parsed.data) : null;
}

export function parseSessionTerminalAccountAssignmentJson(raw: string | null): TerminalAccountAssignmentV1 | null {
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw);
    const validated = TerminalAccountAssignmentV1Schema.safeParse(parsed);
    return validated.success ? validated.data : null;
  } catch {
    return null;
  }
}

export function serializeSessionConnectedServicesUpdatedAtForEnv(value: unknown): string | null {
  return typeof value === 'number' && Number.isFinite(value) ? String(Math.trunc(value)) : null;
}

export function parseSessionConnectedServicesUpdatedAtEnv(raw: string | null): number | null {
  if (raw === null) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
}
