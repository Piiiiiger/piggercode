export const CLAUDE_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

export type ClaudeEffortLevel = (typeof CLAUDE_EFFORT_LEVELS)[number];

const CLAUDE_EFFORT_LEVELS_BY_MODEL_ID: ReadonlyMap<string, readonly ClaudeEffortLevel[]> = new Map([
  ['claude-fable-5-2', ['low', 'medium', 'high', 'xhigh', 'max']],
  ['claude-fable-5-1', ['low', 'medium', 'high', 'xhigh', 'max']],
  ['claude-opus-5-6', ['low', 'medium', 'high', 'xhigh', 'max']],
  ['claude-sonnet-5-6', ['low', 'medium', 'high', 'xhigh', 'max']],
  ['claude-opus-5-5', ['low', 'medium', 'high', 'xhigh', 'max']],
  ['claude-sonnet-5-5', ['low', 'medium', 'high', 'xhigh', 'max']],
  ['claude-haiku-5-5', ['low', 'medium', 'high', 'xhigh', 'max']],
  ['claude-opus-5', ['low', 'medium', 'high', 'xhigh', 'max']],
  ['claude-sonnet-5', ['low', 'medium', 'high', 'xhigh', 'max']],
  ['claude-fable-5', ['low', 'medium', 'high', 'xhigh', 'max']],
  ['claude-opus-4-8', ['low', 'medium', 'high', 'xhigh', 'max']],
  ['claude-opus-4-7', ['low', 'medium', 'high', 'xhigh', 'max']],
  ['claude-opus-4-6', ['low', 'medium', 'high', 'max']],
  ['claude-sonnet-4-6', ['low', 'medium', 'high']],
  ['claude-opus-4-5', ['low', 'medium', 'high']],
]);

/**
 * Normalize a model id for catalog LOOKUP only.
 *
 * Strips a trailing bracket suffix (e.g. the `[1m]` extended-context variant of
 * `claude-fable-5[1m]`) and a snapshot date (`claude-sonnet-5-6-20261221`) so variant ids
 * resolve the same effort facts as the bare id.
 * Never use this for the send path — the suffix is meaningful to Claude Code and must
 * reach the CLI unmutated.
 */
function normalizeModelId(raw: unknown): string {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return value.replace(/\[[^\]]*\]$/u, '').replace(/-\d{8}$/u, '');
}

export function resolveClaudeEffortLevelsForModelId(modelIdRaw: unknown): readonly ClaudeEffortLevel[] {
  const modelId = normalizeModelId(modelIdRaw);
  return modelId.length > 0 ? (CLAUDE_EFFORT_LEVELS_BY_MODEL_ID.get(modelId) ?? []) : [];
}

export function isClaudeEffortSupportedModelId(modelIdRaw: unknown): boolean {
  return resolveClaudeEffortLevelsForModelId(modelIdRaw).length > 0;
}

export function isClaudeEffortMaxSupportedModelId(modelIdRaw: unknown): boolean {
  return resolveClaudeEffortLevelsForModelId(modelIdRaw).includes('max');
}

/**
 * Ultracode is a session-only Claude Code SETTING (Dynamic Workflows on every task; the effort
 * stays as chosen), not a 6th effort level. Claude offers it on xhigh-capable models.
 */
export function isClaudeUltracodeSupportedModelId(modelIdRaw: unknown): boolean {
  return resolveClaudeEffortLevelsForModelId(modelIdRaw).includes('xhigh');
}

/** The models Claude Code starts at medium (its model config); Opus 4.7 starts at xhigh, every other model at high. */
const CLAUDE_MEDIUM_DEFAULT_EFFORT_MODEL_IDS: ReadonlySet<string> = new Set([
  'claude-fable-5-2',
  'claude-opus-5-6',
  'claude-sonnet-5-6',
  'claude-opus-5-5',
  'claude-sonnet-5-5',
  'claude-haiku-5-5',
]);

/** The level Claude Code starts the model at when none is chosen or saved: what pickers preselect. */
export function resolveClaudeDefaultEffortLevelForModelId(modelIdRaw: unknown): ClaudeEffortLevel | null {
  const modelId = normalizeModelId(modelIdRaw);
  const levels = resolveClaudeEffortLevelsForModelId(modelId);
  if (levels.length === 0) return null;
  if (CLAUDE_MEDIUM_DEFAULT_EFFORT_MODEL_IDS.has(modelId)) return 'medium';
  return modelId === 'claude-opus-4-7' ? 'xhigh' : 'high';
}

export function formatClaudeEffortLevelLabel(level: ClaudeEffortLevel): string {
  switch (level) {
    case 'low':
      return 'Low';
    case 'medium':
      return 'Medium';
    case 'high':
      return 'High';
    case 'xhigh':
      return 'XHigh';
    case 'max':
      return 'Max';
  }
}
