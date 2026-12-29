import { z } from 'zod';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { HappyError } from '@/utils/errors/errors';
import { backoff } from '@/utils/timing/time';
import { serverFetch } from '@/sync/http/client';
import { invalidateAccountEncryptionModeCache } from './apiAccountEncryptionMode';
import {
  AccountEncryptionMigrateSuccessResponseSchema,
  AccountEncryptionMigrateAnyErrorResponseSchema,
  type AccountEncryptionMigrateAnyErrorResponse,
  type AccountEncryptionMigrateRequest,
} from '@piggercode/protocol';
import { t } from '@/text';

export { AccountEncryptionMigrateRequestSchema, type AccountEncryptionMigrateRequest } from '@piggercode/protocol';

function createRefusalError(refusal: AccountEncryptionMigrateAnyErrorResponse, status: number): HappyError {
  switch (refusal.error) {
    case 'not_found':
      return new HappyError(t('settingsAccount.encryptionErrors.notAllowed'), false, { status, kind: 'config', code: refusal.error });
    case 'invalid-params':
      return refusal.reason
        ? new HappyError(t('errors.errorCode', { code: refusal.reason }), false, { status, kind: 'server', code: refusal.reason })
        // The app has checked the request against its own schema: a relay that refuses it knows an earlier one.
        : new HappyError(t('settingsAccount.encryptionErrors.relayOutdated'), false, { status, kind: 'server', code: refusal.error });
    case 'version-mismatch':
    case 'connected_services_not_empty':
    case 'automations_not_empty':
    case 'machines_migration_incomplete':
    case 'session_drafts_migration_incomplete':
    case 'session_drafts_version_mismatch':
      return new HappyError(t('settingsAccount.encryptionErrors.accountChanged'), false, { status, kind: 'server', code: refusal.error });
    default:
      return new HappyError(t('errors.errorCode', { code: refusal.error }), false, { status, kind: 'server', code: refusal.error });
  }
}

export async function migrateAccountEncryptionMode(
  credentials: AuthCredentials,
  request: AccountEncryptionMigrateRequest,
): Promise<import('@piggercode/protocol').AccountEncryptionMigrateSuccessResponse> {
  return await backoff(async () => {
    const response = await serverFetch(
      '/v1/account/encryption/migrate',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${credentials.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(request),
      },
      { includeAuth: false },
    );

    const data: unknown = await response.json().catch(() => null);
    const success = AccountEncryptionMigrateSuccessResponseSchema.safeParse(data);
    if (response.ok && success.success) {
      invalidateAccountEncryptionModeCache();
      return success.data;
    }

    const refusal = AccountEncryptionMigrateAnyErrorResponseSchema.safeParse(data);
    if (refusal.success) throw createRefusalError(refusal.data, response.status);

    if (response.status === 404) {
      throw new HappyError(t('settingsAccount.encryptionErrors.notAllowed'), false, {
        status: response.status,
        kind: 'config',
      });
    }

    throw new HappyError(t('errors.relayStatus', { status: String(response.status) }), false, { status: response.status, kind: 'server' });
  });
}

const AccountEncryptionMachineMigrationCandidateSchema = z.object({
  id: z.string().min(1),
  metadata: z.string(),
  metadataVersion: z.number().int().nonnegative(),
  daemonState: z.string().nullable(),
  daemonStateVersion: z.number().int().nonnegative(),
  dataEncryptionKey: z.string().nullable(),
});

/** Reads the server's complete owned Machine inventory for one atomic Account transition. */
export async function fetchAccountEncryptionMigrationMachines(credentials: AuthCredentials) {
  const response = await serverFetch('/v1/machines', {
    headers: { Authorization: `Bearer ${credentials.token}` },
  }, { includeAuth: false });
  if (!response.ok) throw new HappyError(t('settingsAccount.encryptionErrors.machinesFailed'), false, { status: response.status, kind: 'server' });
  return z.array(AccountEncryptionMachineMigrationCandidateSchema).parse(await response.json());
}
