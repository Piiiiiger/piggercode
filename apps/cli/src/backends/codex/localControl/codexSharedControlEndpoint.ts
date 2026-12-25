import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export type CodexSharedControlEndpoint = Readonly<{
  version: 1;
  sessionId: string;
  endpoint: string;
  updatedAt: number;
}>;

function endpointPath(happyHomeDir: string, sessionId: string): string {
  return join(happyHomeDir, 'codex', 'shared-control', 'sessions', `${encodeURIComponent(sessionId)}.json`);
}

function parseEndpoint(raw: string, sessionId: string): CodexSharedControlEndpoint | null {
  const value = JSON.parse(raw) as Partial<CodexSharedControlEndpoint> | null;
  if (!value || value.version !== 1 || value.sessionId !== sessionId) return null;
  if (typeof value.endpoint !== 'string' || value.endpoint.trim().length === 0) return null;
  if (typeof value.updatedAt !== 'number' || !Number.isFinite(value.updatedAt)) return null;
  return value as CodexSharedControlEndpoint;
}

export async function readCodexSharedControlEndpoint(params: Readonly<{
  happyHomeDir: string;
  sessionId: string;
}>): Promise<CodexSharedControlEndpoint | null> {
  try {
    return parseEndpoint(await readFile(endpointPath(params.happyHomeDir, params.sessionId), 'utf8'), params.sessionId);
  } catch {
    return null;
  }
}
