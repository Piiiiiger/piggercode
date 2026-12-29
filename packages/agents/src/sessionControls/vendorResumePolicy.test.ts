import { describe, expect, it } from 'vitest';
import { buildBackendTargetKey } from '@piggercode/protocol';

import { AGENTS_CORE } from '../manifest.js';

import {
  evaluateVendorResumeEligibility,
  resolveProviderSessionIdForBackendTarget,
  resolveVendorResumeIdFromSessionMetadata,
} from './vendorResumePolicy.js';


describe('vendorResumePolicy', () => {
  it('exposes claudeSessionId as the Claude vendor resume id field', () => {
    expect(AGENTS_CORE.claude.resume.vendorResumeIdField).toBe('claudeSessionId');
  });

  it('resolves vendor resume ids from metadata (trimmed)', () => {
    expect(resolveVendorResumeIdFromSessionMetadata('claude', { claudeSessionId: ' c1 ' })).toBe('c1');
    expect(resolveVendorResumeIdFromSessionMetadata('claude', { claudeSessionId: '   ' })).toBeNull();
  });

  it('prefers vendor session ids from agentRuntimeDescriptorV1 over legacy top-level metadata', () => {
    expect(resolveVendorResumeIdFromSessionMetadata('codex', {
      agentRuntimeDescriptorV1: {
        v: 1,
        providerId: 'codex',
        provider: { backendMode: 'appServer', vendorSessionId: 'runtime_thread' },
      },
      codexSessionId: 'legacy_thread',
    })).toBe('runtime_thread');
  });

  it('rejects when vendor resume id is missing', () => {
    expect(
      evaluateVendorResumeEligibility({
        agentId: 'claude',
        metadata: { flavor: 'claude' },
        accountSettings: {},
      }),
    ).toEqual({ eligible: false, reasonCode: 'vendor_resume_id_missing' });
  });

  it.each(['appServer', 'acp', 'mcp'])(
    'reopens a Codex conversation when background runs connect through %s',
    (codexBackendMode) => {
      expect(
        evaluateVendorResumeEligibility({
          agentId: 'codex',
          metadata: { codexSessionId: 'x1' },
          accountSettings: { codexBackendMode },
        }),
      ).toEqual({ eligible: true, vendorResumeId: 'x1' });
    },
  );

  it('reopens a Codex conversation whose session recorded another runtime', () => {
    expect(
      evaluateVendorResumeEligibility({
        agentId: 'codex',
        metadata: { codexSessionId: 'x1', codexBackendMode: 'mcp' },
        accountSettings: {},
      }),
    ).toEqual({ eligible: true, vendorResumeId: 'x1' });
  });

  it('rejects when the backend is disabled by account settings', () => {
    expect(
      evaluateVendorResumeEligibility({
        agentId: 'codex',
        metadata: { codexSessionId: 'x1' },
        accountSettings: {
          codexBackendMode: 'acp',
          backendEnabledByTargetKey: {
            [buildBackendTargetKey({ kind: 'builtInAgent', agentId: 'codex' })]: false,
          },
        },
      }),
    ).toEqual({ eligible: false, reasonCode: 'backend_disabled_by_account_settings' });
  });
});
