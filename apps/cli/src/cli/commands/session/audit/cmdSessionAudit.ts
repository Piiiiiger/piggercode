import { readFlagValue } from '@/cli/commands/shared/argvFlags';

export const PIGGERCODE_AUDIT_ENDPOINT_URL_ENV_VAR = 'PIGGERCODE_AUDIT_ENDPOINT_URL' as const;
export const PIGGERCODE_AUDIT_PROMPT_FILE_ENV_VAR = 'PIGGERCODE_AUDIT_PROMPT_FILE' as const;

const ALLOWED_AUDIT_OPS = new Set(['start', 'wait', 'reply', 'status', 'ack']);

export async function cmdSessionAudit(
  argv: readonly string[],
  deps?: Readonly<{
    endpointUrl?: string;
    writeStdout?: (line: string) => void;
  }>,
): Promise<void> {
  const op = String(argv[1] ?? '').trim();
  if (!ALLOWED_AUDIT_OPS.has(op)) {
    throw new Error('Usage: piggercode session audit <start|wait|reply|status|ack> [--input-json <json>] [--json]');
  }

  const endpointBase = (deps?.endpointUrl ?? process.env[PIGGERCODE_AUDIT_ENDPOINT_URL_ENV_VAR] ?? '')
    .trim()
    .replace(/\/+$/u, '');
  if (!endpointBase) {
    throw new Error(`Missing ${PIGGERCODE_AUDIT_ENDPOINT_URL_ENV_VAR} in session environment`);
  }

  const rawJson = readFlagValue(argv, '--input-json');
  const body = rawJson && rawJson.trim().length > 0 ? JSON.parse(rawJson) : {};

  const res = await fetch(`${endpointBase}/${op}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

  const payload = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!res.ok) {
    throw new Error(
      typeof (payload as { error?: unknown })?.error === 'string'
        ? (payload as { error: string }).error
        : `Audit coordinator returned HTTP ${res.status}`,
    );
  }

  const writeStdout = deps?.writeStdout ?? ((line: string) => process.stdout.write(`${line}\n`));
  writeStdout(JSON.stringify(payload));
}
