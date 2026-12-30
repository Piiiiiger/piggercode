export const CLAUDE_AUTH_ENV_KEYS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_OAUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_REFRESH_TOKEN',
  'CLAUDE_CODE_OAUTH_SCOPES',
  'CLAUDE_CODE_SETUP_TOKEN',
  // Claude Code 2.1.358 takes a named profile and a federated identity before the login of its config folder.
  'ANTHROPIC_PROFILE',
  'ANTHROPIC_FEDERATION_RULE_ID',
  'ANTHROPIC_IDENTITY_TOKEN',
  'ANTHROPIC_IDENTITY_TOKEN_FILE',
] as const;

export type ClaudeAuthEnvKey = typeof CLAUDE_AUTH_ENV_KEYS[number];

export const CLAUDE_RUNTIME_REFRESH_SECRET_ENV_KEYS = [
  'CLAUDE_CODE_OAUTH_REFRESH_TOKEN',
  'CLAUDE_CODE_OAUTH_SCOPES',
] as const satisfies readonly ClaudeAuthEnvKey[];

/**
 * What sends Claude Code's requests, and the login in them, somewhere other than Anthropic: another address
 * or a cloud. An account's login must not follow what the computer is set to (`isolateClaudeRuntimeAuthEnv`,
 * and `sanitizeClaudeAccountSettingsJson` for the `env` of a settings file, which outranks the environment).
 * Each name stands here in full: Claude Code also has `CLAUDE_CODE_USE_…` switches that change no address.
 */
export const CLAUDE_ROUTING_ENV_KEYS = [
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_UNIX_SOCKET',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_ANTHROPIC_AWS',
  'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD',
  'CLAUDE_CODE_USE_MANTLE',
  'CLAUDE_CODE_USE_GATEWAY',
  'CLAUDE_CODE_USE_GATEWAY_AUTH',
  // Changes no address, but whoever sets it names address and login, and Claude Code takes no login of its folder then.
  'CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST',
] as const;

/** What only that other provider understands: its model names and headers. They go with its address. */
export const CLAUDE_ROUTING_COMPANION_ENV_KEYS = [
  'ANTHROPIC_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'ANTHROPIC_DEFAULT_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_DEFAULT_FABLE_MODEL',
  'ANTHROPIC_CUSTOM_MODEL_OPTION',
  'CLAUDE_CODE_SUBAGENT_MODEL',
  'CLAUDE_CODE_WORKFLOW_SUBAGENT_MODEL',
  'ANTHROPIC_CUSTOM_HEADERS',
] as const;

/**
 * With this set, Claude Code goes on with a conversation that another account began. Otherwise it asks in a
 * terminal, and a run without one ends (2.1.358, for a conversation of a login that names its account).
 */
export const CLAUDE_DISABLE_ACCOUNT_DIALOG_ENV_KEY = 'CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG';

export const CLAUDE_CONFIG_ENV_KEYS = [
  'CLAUDE_CONFIG_DIR',
] as const;
