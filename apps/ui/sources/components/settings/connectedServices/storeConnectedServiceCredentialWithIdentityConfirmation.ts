import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { Modal } from '@/modal';
import { storeConnectedServiceCredentialForAccount } from '@/sync/domains/connectedServices/storeConnectedServiceCredentialForAccount';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import {
  isConnectedServiceSubscriptionLogin,
  type ConnectedServiceCredentialRecordV1,
  type ConnectedServiceId,
} from '@piggercode/protocol';

import { chooseOnlyManagingMachine } from './management/connectedServicesManagementCommands';

const PROVIDER_IDENTITY_MISMATCH_ERROR = 'connect_reconnect_provider_identity_mismatch';

type StoredConnectedServiceCredentialParams = Readonly<{
  serviceId: ConnectedServiceId;
  profileId: string;
  record: ConnectedServiceCredentialRecordV1;
}>;

type StoreConnectedServiceCredentialWithIdentityConfirmationOptions = Readonly<{
  onStored?: (params: StoredConnectedServiceCredentialParams) => void | Promise<void>;
}>;

function isProviderIdentityMismatchError(error: unknown): boolean {
  return error instanceof Error && error.message === PROVIDER_IDENTITY_MISMATCH_ERROR;
}

function readExpectedCredentialRevision(error: unknown): string | null | undefined {
  if (!error || typeof error !== 'object' || !('expectedCredentialRevision' in error)) return undefined;
  const revision = (error as { expectedCredentialRevision?: unknown }).expectedCredentialRevision;
  return typeof revision === 'string' || revision === null ? revision : undefined;
}

async function runStoredEffects(
  onStored: StoreConnectedServiceCredentialWithIdentityConfirmationOptions['onStored'],
  params: StoredConnectedServiceCredentialParams,
): Promise<void> {
  // The login is stored either way; where no machine could be named, the accounts page shows that none is set.
  if (isConnectedServiceSubscriptionLogin(params.serviceId)) await chooseOnlyManagingMachine();
  if (!onStored) return;

  try {
    fireAndForget(Promise.resolve(onStored(params)), {
      tag: 'storeConnectedServiceCredentialWithIdentityConfirmation.onStored',
    });
  } catch (error) {
    fireAndForget(Promise.reject(error), {
      tag: 'storeConnectedServiceCredentialWithIdentityConfirmation.onStored',
    });
  }
}

export async function storeConnectedServiceCredentialWithIdentityConfirmation(
  credentials: AuthCredentials,
  params: StoredConnectedServiceCredentialParams,
  options: StoreConnectedServiceCredentialWithIdentityConfirmationOptions = {},
): Promise<boolean> {
  let expectedCredentialRevision: string | null | undefined;
  try {
    await storeConnectedServiceCredentialForAccount(credentials, params);
    await runStoredEffects(options.onStored, params);
    return true;
  } catch (error) {
    if (!isProviderIdentityMismatchError(error)) throw error;
    expectedCredentialRevision = readExpectedCredentialRevision(error);
  }

  const confirmed = await Modal.confirm(
    t('connectedServices.reconnect.identityMismatchTitle'),
    t('connectedServices.reconnect.identityMismatchBody'),
    {
      confirmText: t('connectedServices.reconnect.identityMismatchConfirm'),
      cancelText: t('common.cancel'),
    },
  );
  if (!confirmed) return false;

  await storeConnectedServiceCredentialForAccount(credentials, params, {
    allowProviderIdentityChange: true,
    ...(expectedCredentialRevision !== undefined ? { expectedCredentialRevision } : {}),
  });
  await runStoredEffects(options.onStored, params);
  return true;
}
