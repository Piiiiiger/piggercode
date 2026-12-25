import { processInstanceFingerprintMatches, readProcessInstanceFingerprintSync } from '@piggercode/cli-common/processInstance';

import { readProcessRunState } from '@/daemon/processRunState';
import { killProcessTree } from '@/agent/runtime/process/killProcessTree';
import type { OwnedTerminalProcessIdentity } from './ownedTerminalProcess';

/** This is process custody, not the lifetime of its borrowed terminal shell. */
export async function readTerminalClientProcessState(identity: OwnedTerminalProcessIdentity): Promise<'alive' | 'dead' | 'unknown'> {
  const state = await readProcessRunState(identity.pid);
  if (state === 'dead' || state === 'zombie') return 'dead';
  const fingerprint = readProcessInstanceFingerprintSync(identity.pid);
  if (!fingerprint) return 'unknown';
  return processInstanceFingerprintMatches(identity.processInstanceFingerprint, fingerprint) ? 'alive' : 'dead';
}

export async function retireTerminalClientProcess(identity: OwnedTerminalProcessIdentity): Promise<void> {
  const state = await readTerminalClientProcessState(identity);
  if (state === 'dead') return;
  if (state !== 'alive') throw new Error('terminal_native_client_custody_unknown');
  await killProcessTree({ pid: identity.pid });
}
