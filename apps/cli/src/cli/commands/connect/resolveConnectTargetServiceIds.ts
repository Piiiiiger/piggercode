import { AGENTS_CORE } from '@piggercode/agents';
import { ConnectedServiceIdSchema, THIRD_PARTY_CONNECTED_SERVICE_ID, type ConnectedServiceId } from '@piggercode/protocol';

/** The services a target of `connect` stands for: those it can connect. A third-party account is added in the app. */
export function resolveConnectTargetServiceIds(targetId: string): ConnectedServiceId[] {
  const normalized = String(targetId ?? '').trim().toLowerCase();
  if (!normalized) return [];
  if (normalized === 'github') return ['github'];

  const core = (AGENTS_CORE as Record<string, { cloudConnect?: unknown; connectedServices?: { supportedServiceIds: readonly unknown[] } | null }>)[normalized];
  if (!core?.cloudConnect) return [];

  const supported = core.connectedServices?.supportedServiceIds ?? [];
  return supported
    .map((serviceId) => ConnectedServiceIdSchema.parse(serviceId))
    .filter((serviceId) => serviceId !== THIRD_PARTY_CONNECTED_SERVICE_ID);
}
