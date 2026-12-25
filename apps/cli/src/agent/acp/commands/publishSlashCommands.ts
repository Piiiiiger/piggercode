export type SlashCommandDetail = {
  command: string;
  description?: string;
};

function normalizeCommandName(name: unknown): string | null {
  if (typeof name !== 'string') return null;
  const trimmed = name.trim();
  if (!trimmed) return null;
  return trimmed.startsWith('/') ? trimmed.slice(1) : trimmed;
}

export function normalizeAvailableCommands(input: unknown): SlashCommandDetail[] {
  if (!Array.isArray(input)) return [];
  const details: SlashCommandDetail[] = [];
  const seen = new Set<string>();

  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const command = normalizeCommandName(obj.name);
    if (!command) continue;
    if (seen.has(command)) continue;
    seen.add(command);
    const description = typeof obj.description === 'string' ? obj.description.trim() : undefined;
    details.push({ command, ...(description ? { description } : {}) });
  }

  details.sort((a, b) => a.command.localeCompare(b.command));
  return details;
}
