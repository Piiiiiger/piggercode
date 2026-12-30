import { THIRD_PARTY_CONNECTED_SERVICE_ID } from '@piggercode/protocol';

import { CLAUDE_ROUTING_ENV_KEYS } from '@/backends/claude/auth/claudeAuthEnvKeys';
import { findClaudeConnectedServiceSelection } from '@/backends/claude/connectedServices/claudeConnectedServiceIds';
import { isolateClaudeRuntimeAuthEnv } from '@/backends/claude/spawn/isolateClaudeRuntimeAuthEnv';
import { logger } from '@/ui/logger';

/** Which names for models the service understands that a Claude process sends its requests to. */
export type ClaudeModelNames =
  /** Anthropic: those of Claude models. */
  | Readonly<{ of: 'anthropic' }>
  /** An address or a cloud the start names: unknown here. */
  | Readonly<{ of: 'gateway' }>
  /** The service of a third-party account: its own, as the account has them. */
  | Readonly<{ of: 'third_party'; models: readonly string[] }>;

/** `env` is that of the start, which still says what comes from the account. */
export function readClaudeModelNames(env: NodeJS.ProcessEnv): ClaudeModelNames {
  const serviceId = findClaudeConnectedServiceSelection(env)?.serviceId;
  const childEnv = isolateClaudeRuntimeAuthEnv({ ...env });
  if (serviceId === THIRD_PARTY_CONNECTED_SERVICE_ID) {
    const models = [childEnv.ANTHROPIC_MODEL, childEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL]
      .filter((name): name is string => Boolean(name));
    return { of: 'third_party', models: [...new Set(models)] };
  }
  return { of: CLAUDE_ROUTING_ENV_KEYS.some((key) => childEnv[key]) ? 'gateway' : 'anthropic' };
}

/** A thinking level is a parameter of Claude models; a third-party service may refuse a request that has one. */
export function claudeModelsHaveThinkingLevels(names: ClaudeModelNames): boolean {
  return names.of !== 'third_party';
}

const isClaudeModelName = (name: string): boolean => /^claude/iu.test(name);

/** Claude Code itself turns these into a model of whichever service is behind the account. */
const isShortName = (name: string): boolean => /^(?:default|best|fable|opus|opusplan|sonnet|haiku)(?:\[1m\])?$/iu.test(name);

/** `[1m]` only tells Claude Code how much the model reads at once; the service never sees it. */
const withoutContextMark = (name: string): string => name.replace(/\[1m\]$/iu, '');

/**
 * The model a start passes to Claude (`--model`), for terminals and background runs alike: the one chosen for it,
 * else the one the conversation last answered with. Null leaves it to the account and to Claude's own settings, also
 * where the service behind the account would not know the name.
 */
export function resolveClaudeLaunchModelId(params: Readonly<{
  names: ClaudeModelNames;
  chosen: string | null;
  /** The service the model was chosen for, when the session may be on another account by now. */
  chosenFor?: ClaudeModelNames;
  lastReply: string | null;
}>): string | null {
  const { names, chosen, chosenFor = names, lastReply } = params;
  const ownName = (name: string): string | null => (names.of === 'third_party'
    ? names.models.find((model) => withoutContextMark(model) === withoutContextMark(name)) ?? null
    : null);
  if (chosen) {
    const own = ownName(chosen);
    if (own) return own;
    // Any other name is one the user typed, which only the service it was typed for may know.
    const passes = isClaudeModelName(chosen)
      ? names.of !== 'third_party'
      : isShortName(chosen) || JSON.stringify(names) === JSON.stringify(chosenFor);
    if (passes) return chosen;
    logger.infoFile(`[claude-models] The service of this account has no ${chosen}, which was chosen for another one`);
  }
  if (!lastReply) return null;
  if (names.of === 'third_party') return ownName(lastReply);
  if (names.of === 'gateway' || isClaudeModelName(lastReply)) return lastReply;
  // Without a model Claude Code asks for the one the conversation names, which only another service has.
  return 'default';
}
