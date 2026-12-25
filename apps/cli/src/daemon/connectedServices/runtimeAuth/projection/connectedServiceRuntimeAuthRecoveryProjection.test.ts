import { describe, expect, it } from 'vitest';

import { buildRuntimeAuthRecoveryTerminalResult } from './connectedServiceRuntimeAuthRecoveryProjection';
import type { ConnectedServiceRuntimeFailureClassification } from '../types';

const classification: ConnectedServiceRuntimeFailureClassification = {
  kind: 'auth_expired',
  serviceId: 'openai-codex',
  profileId: 'backup',
  groupId: 'codex-main',
  resetsAtMs: null,
  planType: null,
  rateLimits: null,
  source: 'stable_provider_message',
};

describe('normalizeConnectedServiceRuntimeAuthRecoveryProjection', () => {
  it('distinguishes terminal policy decisions from explicit recovery cancellation', () => {
    for (const reason of ['switch_reason_disabled', 'auto_switch_disabled', 'selection_mismatch']) {
      expect(buildRuntimeAuthRecoveryTerminalResult({
        classification,
        recovery: { status: 'cancelled', terminalReason: reason },
      }).status).toBe('recovery_terminal');
    }
    expect(buildRuntimeAuthRecoveryTerminalResult({
      classification,
      recovery: { status: 'cancelled', terminalReason: 'usage_limit_recovery_cancelled' },
    }).status).toBe('recovery_cancelled');
    expect(buildRuntimeAuthRecoveryTerminalResult({
      classification,
      recovery: { status: 'cancelled', terminalReason: null },
    }).status).toBe('recovery_cancelled');
  });
});
