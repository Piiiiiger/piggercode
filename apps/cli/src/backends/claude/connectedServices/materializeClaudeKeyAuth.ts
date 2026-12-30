import type { ConnectedServiceCredentialRecordV1, ConnectedServiceEndpointV1 } from '@piggercode/protocol';

/** The least Claude Code (2.1.358) takes as the point to shorten a conversation at; for less it warns at every start. */
const LEAST_AUTO_COMPACT_WINDOW = 100_000;

/**
 * What Claude Code has to know of a third-party service: its address and, as it understands no name of a Claude
 * model, which of its own each of them stands for. Claude Code cannot know either how much such a model reads at
 * once. The first of the two names for that counts for every model but one whose name ends in `[1m]`, the second
 * for that one too (Claude Code 2.1.358).
 */
function endpointEnv(endpoint: ConnectedServiceEndpointV1): Record<string, string> {
  const contextWindow = endpoint.contextWindowTokens ?? null;
  return {
    ANTHROPIC_BASE_URL: endpoint.baseUrl,
    ANTHROPIC_MODEL: endpoint.model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: endpoint.model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: endpoint.model,
    ANTHROPIC_DEFAULT_FABLE_MODEL: endpoint.model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: endpoint.smallModel ?? endpoint.model,
    ...(contextWindow === null ? {} : {
      CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(contextWindow),
      ...(contextWindow < LEAST_AUTO_COMPACT_WINDOW ? {} : { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(contextWindow) }),
    }),
    // Reports and checks of Claude Code's own go to Anthropic, which this account has nothing to do with.
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    // Without it, what the settings of a project name for the address, the login and the models counts before all this.
    CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '1',
  };
}

/** The environment of a Claude process that runs on a key: one of Anthropic's, or one of a third-party service. */
export function materializeClaudeKeyAuth(params: Readonly<{
  record: ConnectedServiceCredentialRecordV1;
}>): Readonly<Record<string, string>> {
  if (params.record.kind === 'oauth') {
    throw new Error('Anthropic OAuth credentials are not supported. Reconnect using an Anthropic API key.');
  }
  const { token, endpoint } = params.record.token;
  return endpoint
    ? { ANTHROPIC_AUTH_TOKEN: token, ...endpointEnv(endpoint) }
    : { ANTHROPIC_API_KEY: token };
}
