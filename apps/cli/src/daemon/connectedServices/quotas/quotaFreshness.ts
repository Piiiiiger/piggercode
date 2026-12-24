import { readPositiveIntEnv } from '@/utils/readPositiveIntEnv';

/** How old a login's quota reading may be before a choice between logins reads it again. */
export function resolveConnectedServiceQuotaFreshnessMs(): number {
  const configured = readPositiveIntEnv('PIGGERCODE_CONNECTED_SERVICES_AUTH_GROUP_QUOTA_FRESHNESS_MS', 5 * 60_000);
  return Math.min(60 * 60_000, Math.max(1_000, configured));
}
