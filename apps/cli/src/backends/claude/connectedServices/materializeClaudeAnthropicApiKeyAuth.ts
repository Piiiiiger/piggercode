import type { ConnectedServiceCredentialRecordV1 } from '@piggercode/protocol';

export function materializeClaudeAnthropicApiKeyAuth(params: Readonly<{
  record: ConnectedServiceCredentialRecordV1;
}>): Readonly<{ env: Readonly<{ ANTHROPIC_API_KEY: string }> }> {
  if (params.record.kind === 'oauth') {
    throw new Error('Anthropic OAuth credentials are not supported. Reconnect using an Anthropic API key.');
  }
  return { env: { ANTHROPIC_API_KEY: params.record.token.token } };
}
