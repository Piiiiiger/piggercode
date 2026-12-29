import { runCliCommand } from '../process/cliCommand';

export type JsonEnvelope = {
  ok: boolean;
  kind: string;
  data?: unknown;
  error?: unknown;
};

function pickLastJsonEnvelope(text: string): JsonEnvelope {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!line) continue;
    if (!(line.startsWith('{') || line.startsWith('['))) continue;
    try {
      const parsed = JSON.parse(line) as JsonEnvelope;
      if (parsed && typeof parsed === 'object' && typeof parsed.ok === 'boolean' && typeof parsed.kind === 'string') {
        return parsed;
      }
    } catch {
      // keep scanning backwards
    }
  }
  throw new Error(`Failed to parse JSON envelope from CLI stdout: ${JSON.stringify(lines.slice(-20).join('\n'))}`);
}

export async function runCliJson(params: Parameters<typeof runCliCommand>[0]): Promise<JsonEnvelope> {
  return pickLastJsonEnvelope(await runCliCommand(params));
}
