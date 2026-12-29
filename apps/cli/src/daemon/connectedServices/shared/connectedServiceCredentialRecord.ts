import type { ConnectedServiceCredentialRecordV1 } from '@piggercode/protocol';

export type ConnectedServiceOauthCredentialRecord = ConnectedServiceCredentialRecordV1 & { kind: 'oauth' };
export type ConnectedServiceTokenCredentialRecord = ConnectedServiceCredentialRecordV1 & { kind: 'token' };

export function requireConnectedServiceOauthCredentialRecord(
  record: ConnectedServiceCredentialRecordV1,
): ConnectedServiceOauthCredentialRecord {
  if (record.kind !== 'oauth') {
    throw new Error(`Expected oauth credential record for ${record.serviceId}/${record.profileId}`);
  }
  return record;
}

export function requireConnectedServiceTokenCredentialRecord(
  record: ConnectedServiceCredentialRecordV1,
): ConnectedServiceTokenCredentialRecord {
  if (record.kind !== 'token') {
    throw new Error(`Expected token credential record for ${record.serviceId}/${record.profileId}`);
  }
  return record;
}
