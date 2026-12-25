import { describe, expect, it, vi } from 'vitest';

import { t } from '@/text';

import {
  isConnectedServiceCredentialMutationSupersededError,
  refreshConnectedServiceProfileAfterSupersededMutation,
  resolveConnectedServiceSettingsErrorMessage,
} from './connectedServiceSettingsErrors';

describe('connected-service settings errors', () => {
  it('recognizes a stale guarded credential mutation', () => {
    expect(isConnectedServiceCredentialMutationSupersededError({
      code: 'connect_credential_mutation_superseded',
      status: 409,
    })).toBe(true);
    expect(isConnectedServiceCredentialMutationSupersededError({
      code: 'connect_credential_referenced_by_group',
      status: 409,
    })).toBe(false);
  });

  it('refreshes authoritative profile state only for a stale credential mutation', async () => {
    const refreshProfile = vi.fn(async () => {});

    await refreshConnectedServiceProfileAfterSupersededMutation({
      code: 'connect_credential_mutation_superseded',
      status: 409,
    }, refreshProfile);
    await refreshConnectedServiceProfileAfterSupersededMutation({
      code: 'connect_credential_request_failed',
      status: 500,
    }, refreshProfile);

    expect(refreshProfile).toHaveBeenCalledTimes(1);
  });

  it('says what failed, then why, and never the relay route', () => {
    const failed = t('connectedServices.detail.errors.requestFailed');
    expect(resolveConnectedServiceSettingsErrorMessage(new Error('The account is locked.'))).toBe(`${failed}\n\nThe account is locked.`);
    expect(resolveConnectedServiceSettingsErrorMessage(new TypeError('Failed to fetch'))).toBe(`${failed}\n\n${t('errors.networkError')}`);
    expect(resolveConnectedServiceSettingsErrorMessage(new Error('Failed connected-service group request: /v1/x (500)'))).toBe(failed);
    expect(resolveConnectedServiceSettingsErrorMessage(null)).toBe(failed);
  });
});
