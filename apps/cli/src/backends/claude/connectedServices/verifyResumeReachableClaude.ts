import { stat } from 'node:fs/promises';
import { basename } from 'node:path';

import type { VerifyResumeReachableResult } from '@/backends/connectedServices/verifyResumeReachableTypes';
import { findClaudeTranscript, readClaudeSessionId } from '@/backends/claude/utils/findClaudeTranscript';
import { resolveConfiguredClaudeConfigDir } from '@/backends/claude/utils/resolveConfiguredClaudeConfigDir';

export const CLAUDE_CONNECTED_SERVICES_LEGACY_RESTART_SAME_HOME_ENV =
  'PIGGERCODE_CONNECTED_SERVICES_LEGACY_CLAUDE_RESTART_SAME_HOME' as const;

function isLegacyClaudeConnectedServicesRollbackEnabled(env: NodeJS.ProcessEnv): boolean {
  return env[CLAUDE_CONNECTED_SERVICES_LEGACY_RESTART_SAME_HOME_ENV] === '1';
}

async function isReadableFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * Provider reachability probe for Claude: is `<id>.jsonl` present where Claude's `--resume <id>`
 * reads (the target `CLAUDE_CONFIG_DIR/projects` store) — OR at the persisted candidate session
 * file that materialization WILL import before spawn (RD-MAT-5 / D8)?
 *
 * When `targetStrict` is set (the K1 §2 spawn gate, post-materialization), the candidate
 * source-proof is skipped: reachability must be proven from the EXACT final store the vendor reads.
 */
export async function verifyResumeReachableClaude(params: Readonly<{
  vendorResumeId: string | null | undefined;
  processEnv?: NodeJS.ProcessEnv;
  candidatePersistedSessionFile?: string | null;
  targetStrict?: boolean;
}>): Promise<VerifyResumeReachableResult> {
  const processEnv = params.processEnv ?? process.env;
  if (isLegacyClaudeConnectedServicesRollbackEnabled(processEnv)) {
    return { ok: true, resolvedPath: null };
  }

  const vendorResumeId = readClaudeSessionId(params.vendorResumeId);
  if (!vendorResumeId) {
    return { ok: false, reason: 'claude_session_not_in_native_store' };
  }

  const transcript = await findClaudeTranscript({
    claudeConfigDir: resolveConfiguredClaudeConfigDir({ env: processEnv }),
    claudeSessionId: vendorResumeId,
  });
  if (transcript.kind === 'found') return { ok: true, resolvedPath: transcript.path };

  if (params.targetStrict !== true) {
    const candidateResult = await resolveCandidateSourceProof({
      vendorResumeId,
      candidatePersistedSessionFile: params.candidatePersistedSessionFile ?? null,
    });
    if (candidateResult) return candidateResult;
  }

  return {
    ok: false,
    reason: transcript.kind === 'unreadable' ? 'claude_native_store_unreachable' : 'claude_session_not_in_native_store',
  };
}

async function resolveCandidateSourceProof(params: Readonly<{
  vendorResumeId: string;
  candidatePersistedSessionFile: string | null;
}>): Promise<VerifyResumeReachableResult | null> {
  const candidate = typeof params.candidatePersistedSessionFile === 'string'
    ? params.candidatePersistedSessionFile.trim()
    : '';
  if (!candidate) return null;
  if (basename(candidate).toLowerCase() !== `${params.vendorResumeId.toLowerCase()}.jsonl`) return null;
  if (!await isReadableFile(candidate)) return null;
  return { ok: true, resolvedPath: candidate };
}
