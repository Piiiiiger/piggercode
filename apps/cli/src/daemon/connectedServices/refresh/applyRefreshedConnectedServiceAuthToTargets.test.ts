import { describe, expect, it, vi } from 'vitest';

import { applyRefreshedConnectedServiceAuthToTargets } from './applyRefreshedConnectedServiceAuthToTargets';

type Target = Parameters<typeof applyRefreshedConnectedServiceAuthToTargets>[0]['event']['affectedTargets'][number];

function target(sessionId: string, pid: number, profileId = 'Claude2'): Target {
  return {
    sessionId,
    pid,
    agentId: 'claude',
    runtimeIdentityKey: `runtime-${sessionId}`,
    selectionsByServiceId: new Map([['claude-subscription', { kind: 'profile', serviceId: 'claude-subscription', profileId }]]),
  } as unknown as Target;
}

function event(targets: Target[]) {
  return {
    binding: { serviceId: 'claude-subscription', profileId: 'Claude2' },
    affectedTargets: targets,
    credentialRevision: null,
    trigger: 'refresh_triggered_restart',
  } as Parameters<typeof applyRefreshedConnectedServiceAuthToTargets>[0]['event'];
}

describe('applyRefreshedConnectedServiceAuthToTargets', () => {
  it('reports the runtimes whose credential was hot applied', async () => {
    const applyAuth = vi.fn().mockResolvedValue({ ok: true, action: 'hot_applied' });

    const result = await applyRefreshedConnectedServiceAuthToTargets({ event: event([target('s1', 1)]), applyAuth });

    expect([...result.appliedRuntimeIdentityKeys]).toEqual(['runtime-s1']);
    expect(result.notTakenInPlace).toEqual([]);
  });

  it('does not treat a session that needs a restart as a failure, and still handles the others', async () => {
    const restartTarget = target('needs-restart', 1);
    const applyAuth = vi.fn()
      .mockResolvedValueOnce({ ok: false, errorCode: 'hot_apply_restart_required' })
      .mockResolvedValueOnce({ ok: true, action: 'hot_applied' });

    const result = await applyRefreshedConnectedServiceAuthToTargets({
      event: event([restartTarget, target('hot-applies', 2)]),
      applyAuth,
    });

    expect(applyAuth).toHaveBeenCalledTimes(2);
    expect(result.notTakenInPlace).toEqual([{ target: restartTarget, reason: 'lifecycle_policy' }]);
    expect([...result.appliedRuntimeIdentityKeys]).toEqual(['runtime-hot-applies']);
  });

  it('routes nested serviceResultsByServiceId hot_apply_restart_required without partialState to notTakenInPlace while settling siblings', async () => {
    const restartTarget = target('needs-restart', 1);
    const applyAuth = vi.fn()
      .mockResolvedValueOnce({
        ok: false,
        errorCode: 'hot_apply_failed',
        diagnostics: {
          serviceResultsByServiceId: {
            'claude-subscription': { status: 'failed', errorCode: 'hot_apply_restart_required' },
          },
        },
      })
      .mockResolvedValueOnce({ ok: true, action: 'hot_applied' });

    const result = await applyRefreshedConnectedServiceAuthToTargets({
      event: event([restartTarget, target('hot-applies', 2)]),
      applyAuth,
    });

    expect(result.notTakenInPlace).toEqual([{ target: restartTarget, reason: 'adapter_restart_required' }]);
    expect([...result.appliedRuntimeIdentityKeys]).toEqual(['runtime-hot-applies']);
  });

  it('still throws when nested hot_apply_restart_required carries partialState or is a genuine hot_apply_failed', async () => {
    const partialApplyAuth = vi.fn().mockResolvedValue({
      ok: false,
      errorCode: 'hot_apply_failed',
      diagnostics: {
        partialState: 'runtime_auth_partially_applied',
        serviceResultsByServiceId: {
          'claude-subscription': { status: 'failed', errorCode: 'hot_apply_restart_required' },
        },
      },
    });
    await expect(applyRefreshedConnectedServiceAuthToTargets({
      event: event([target('s1', 1)]),
      applyAuth: partialApplyAuth,
    })).rejects.toThrow('connected_service_refreshed_auth_application_failed:hot_apply_failed');

    const genuineFailureApplyAuth = vi.fn().mockResolvedValue({ ok: false, errorCode: 'hot_apply_failed' });
    await expect(applyRefreshedConnectedServiceAuthToTargets({
      event: event([target('s1', 1)]),
      applyAuth: genuineFailureApplyAuth,
    })).rejects.toThrow('connected_service_refreshed_auth_application_failed:hot_apply_failed');
  });

  it('hands metadata-only application and execution-policy-disallowed restarts back to the caller while skipping unchanged targets', async () => {
    const metadataOnly = target('metadata-only', 1);
    const disallowed = target('disallowed', 2);
    const applyAuth = vi.fn()
      .mockResolvedValueOnce({ ok: true, action: 'metadata_updated' })
      .mockResolvedValueOnce({ ok: false, errorCode: 'restart_disallowed_by_execution_policy' })
      .mockResolvedValueOnce({ ok: true, action: 'unchanged' });

    await expect(applyRefreshedConnectedServiceAuthToTargets({
      event: event([metadataOnly, disallowed, target('unchanged', 3)]),
      applyAuth,
    })).resolves.toEqual({
      appliedRuntimeIdentityKeys: new Set(),
      notTakenInPlace: [
        { target: metadataOnly, reason: 'lifecycle_policy' },
        { target: disallowed, reason: 'lifecycle_policy' },
      ],
    });
  });

  it('skips sessions on a different profile and sessions without an id', async () => {
    const applyAuth = vi.fn().mockResolvedValue({ ok: true, action: 'hot_applied' });

    const result = await applyRefreshedConnectedServiceAuthToTargets({
      event: event([target('other-profile', 1, 'Claude1'), target('', 2)]),
      applyAuth,
    });

    expect(applyAuth).not.toHaveBeenCalled();
    expect(result.appliedRuntimeIdentityKeys.size).toBe(0);
  });
});
