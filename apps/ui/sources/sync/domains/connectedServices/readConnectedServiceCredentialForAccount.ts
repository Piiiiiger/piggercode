import {
  assertConnectedServiceCredentialRecordBinding,
  ConnectedServiceCredentialRecordV1Schema,
  openConnectedServiceCredentialCiphertext,
  type ConnectedServiceCredentialRecordV1,
  type ConnectedServiceCredentialRevisionV1,
  type ConnectedServiceId,
} from '@piggercode/protocol';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { getConnectedServiceCredentialSealed } from '@/sync/api/account/apiConnectedServicesV2';
import { getConnectedServiceCredentialPlain } from '@/sync/api/account/apiConnectedServicesV3';

import { resolveAccountScopedCryptoMaterialFromCredentials } from './resolveAccountScopedCryptoMaterialFromCredentials';

/** A stored account and the revision a change to it has to name. Null when this device cannot open it. */
export async function readConnectedServiceCredentialForAccount(
  credentials: AuthCredentials,
  binding: Readonly<{ serviceId: ConnectedServiceId; profileId: string }>,
  mode: 'plain' | 'e2ee',
): Promise<Readonly<{
  record: ConnectedServiceCredentialRecordV1;
  credentialRevision: ConnectedServiceCredentialRevisionV1 | null;
}> | null> {
  if (mode === 'plain') {
    const stored = await getConnectedServiceCredentialPlain(credentials, binding);
    return { record: stored.content.v, credentialRevision: stored.credentialRevision };
  }
  const stored = await getConnectedServiceCredentialSealed(credentials, binding);
  const opened = openConnectedServiceCredentialCiphertext({
    material: resolveAccountScopedCryptoMaterialFromCredentials(credentials),
    ciphertext: stored.sealed.ciphertext,
  });
  const parsed = ConnectedServiceCredentialRecordV1Schema.safeParse(opened?.value);
  if (!parsed.success) return null;
  return {
    record: assertConnectedServiceCredentialRecordBinding({ binding, record: parsed.data }),
    credentialRevision: stored.credentialRevision,
  };
}
