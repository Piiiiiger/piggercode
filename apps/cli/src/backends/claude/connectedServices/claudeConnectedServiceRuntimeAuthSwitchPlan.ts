import type { ConnectedServiceCredentialRecordV1 } from '@piggercode/protocol';

import { materializeClaudeKeyAuth } from './materializeClaudeKeyAuth';

export type ClaudeConnectedServiceRuntimeAuthSwitchPlan = Readonly<{
  supportsHotApply: boolean;
  recovery: 'restart_rematerialize' | 'shared_group_auth_surface_rewrite';
  envKeys: readonly string[];
  materialization:
    | 'key_in_environment'
    | 'claude_code_native_credentials_file';
}>;

export function resolveClaudeConnectedServiceRuntimeAuthSwitchPlan(
  record: ConnectedServiceCredentialRecordV1,
): ClaudeConnectedServiceRuntimeAuthSwitchPlan {
  if (record.serviceId !== 'claude-subscription') {
    return {
      supportsHotApply: false,
      recovery: 'restart_rematerialize',
      envKeys: Object.keys(materializeClaudeKeyAuth({ record })),
      materialization: 'key_in_environment',
    };
  }
  return {
    supportsHotApply: true,
    recovery: 'shared_group_auth_surface_rewrite',
    envKeys: ['CLAUDE_CONFIG_DIR'],
    materialization: 'claude_code_native_credentials_file',
  };
}
