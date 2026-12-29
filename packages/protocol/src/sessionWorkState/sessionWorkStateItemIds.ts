import type { SessionWorkStateItemKindV1 } from './sessionWorkStateV1.js';

function normalizeIdPart(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const normalized = String(value).trim();
  return normalized.length > 0 ? normalized : null;
}

export function buildVendorSessionWorkStateItemId(kind: SessionWorkStateItemKindV1, vendorRef: string): string {
  const normalized = normalizeIdPart(vendorRef);
  if (!normalized) {
    throw new Error('vendorRef is required');
  }
  return `${kind}:${normalized}`;
}
