import {
    normalizeCodexBackendMode as normalizeCanonicalCodexBackendMode,
    resolveMetadataStringOverrideV1,
    type CodexBackendMode,
} from '@piggercode/agents';
import {
    SessionAuthoringValueV1Schema,
    type SessionAuthoringValueV1,
} from '@piggercode/protocol';

import type { Session } from '@/sync/domains/state/storageTypes';

export const normalizeCodexBackendMode = normalizeCanonicalCodexBackendMode;

export function normalizeRequiredString(value: string): string {
    return value.trim();
}

export function normalizeOptionalString(value: string | null | undefined): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

export function normalizeOptionalNumber(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function resolveCanonicalCodexBackendMode(params: Readonly<{
    codexBackendMode?: unknown;
    experimentalCodexAcp?: unknown;
}>): CodexBackendMode | null {
    const codexBackendMode = normalizeCodexBackendMode(params.codexBackendMode);
    if (codexBackendMode) {
        return codexBackendMode;
    }
    return params.experimentalCodexAcp === true ? 'acp' : null;
}

export function normalizeSessionAuthoringConnectedServices(
    value: unknown,
): SessionAuthoringValueV1['connectedServices'] {
    const parsed = SessionAuthoringValueV1Schema.shape.connectedServices.safeParse(value);
    return parsed.success ? parsed.data : null;
}

export function resolveMetadataModelOverride(session: Pick<Session, 'metadata'>): Readonly<{
    modelId: string | null;
    modelUpdatedAt: number | null;
}> {
    const override = resolveMetadataStringOverrideV1(session.metadata as Record<string, unknown> | null, 'modelOverrideV1', 'modelId');
    return {
        modelId: normalizeOptionalString(override?.value),
        modelUpdatedAt: normalizeOptionalNumber(override?.updatedAt),
    };
}
