import { readNonBlankOpaqueIdentifier } from '@/utils/opaqueIdentifiers';

export const PIGGERCODE_SESSION_ID_ENV_KEY = 'PIGGERCODE_SESSION_ID' as const;

/** Stands for the calling session where none calls: a command typed outside of one, another program's MCP client. */
export const NO_CALLING_SESSION_ID = 'cli-global' as const;

/** Returns a usable non-blank managed session id, excluding local `offline-*` placeholders. */
export function normalizeCurrentHappierSessionId(value: unknown): string | null {
  const sessionId = readNonBlankOpaqueIdentifier(value);
  return sessionId && !sessionId.startsWith('offline-') ? sessionId : null;
}

/** Reads the ambient managed session id from an environment after canonical normalization. */
export function readCurrentHappierSessionIdFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  return normalizeCurrentHappierSessionId(env[PIGGERCODE_SESSION_ID_ENV_KEY]);
}
