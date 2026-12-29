import type {
    CapabilityDetectRequest,
    CapabilityDetectResult,
    CapabilityDescriptor,
    CapabilityId,
    CapabilityKind,
    CapabilitiesDescribeResponse,
    CapabilitiesDetectResponse,
    CapabilitiesInvokeRequest,
    CapabilitiesInvokeResponse,
} from '@piggercode/protocol/capabilities';
import type { ChecklistId as ProtocolChecklistId } from '@piggercode/protocol/checklists';
import { readFailureReason } from '@piggercode/protocol';

export type {
    CapabilityDetectRequest,
    CapabilityDetectResult,
    CapabilityDescriptor,
    CapabilityId,
    CapabilityKind,
    CapabilitiesDescribeResponse,
    CapabilitiesDetectResponse,
    CapabilitiesInvokeRequest,
    CapabilitiesInvokeResponse,
};

export type ChecklistId = ProtocolChecklistId;

export type CapabilitiesDetectRequest = {
    checklistId?: ChecklistId | string;
    requests?: CapabilityDetectRequest[];
    overrides?: Partial<Record<CapabilityId, { params?: Record<string, unknown> }>>;
    bypassCache?: boolean;
};

export type CliCapabilityData = {
    available: boolean;
    resolvedPath?: string;
    resolvedCommand?: string;
    resolutionSource?: 'override' | 'system' | 'managed';
    version?: string;
};

export type TmuxCapabilityData = {
    available: boolean;
    resolvedPath?: string;
    version?: string;
};

export type CodexAcpDepData = {
    installed: boolean;
    installDir: string;
    binPath: string | null;
    installedVersion: string | null;
    sourceKind: 'github_release_binary';
    lastInstallLogPath: string | null;
    lastBackgroundUpdateCheckAtMs: number | null;
    latestVersionCheck?:
      | { ok: true; latestVersion: string | null; label: string | null; checkedAt?: number }
      | { ok: false; errorMessage: string; checkedAt?: number };
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseCapabilityId(raw: unknown): CapabilityId | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^(cli|tool|dep)\.[A-Za-z0-9][A-Za-z0-9._-]*$/.test(trimmed)) {
        return trimmed as CapabilityId;
    }
    return null;
}

function parseDetectResult(raw: unknown): CapabilityDetectResult | null {
    if (!isPlainObject(raw)) return null;
    const ok = raw.ok;
    const checkedAt = raw.checkedAt;
    if (typeof ok !== 'boolean') return null;
    if (typeof checkedAt !== 'number') return null;
    if (ok) {
        return { ok: true, checkedAt, data: (raw as any).data };
    }
    const error = (raw as any).error;
    if (!isPlainObject(error) || typeof error.message !== 'string') return null;
    const code = (error as any).code;
    return { ok: false, checkedAt, error: { message: error.message, ...(typeof code === 'string' ? { code } : {}) } };
}

export function parseCapabilitiesDetectResponse(raw: unknown): CapabilitiesDetectResponse | null {
    if (!isPlainObject(raw)) return null;
    if (raw.protocolVersion !== 1) return null;
    const resultsRaw = raw.results;
    if (!isPlainObject(resultsRaw)) return null;

    const results: Partial<Record<CapabilityId, CapabilityDetectResult>> = {};
    for (const [k, v] of Object.entries(resultsRaw)) {
        const id = parseCapabilityId(k);
        if (!id) continue;
        const parsed = parseDetectResult(v);
        if (parsed) results[id] = parsed;
    }

    return { protocolVersion: 1, results };
}

export function parseCapabilitiesInvokeResponse(raw: unknown): CapabilitiesInvokeResponse | null {
    if (!isPlainObject(raw)) return null;
    const ok = raw.ok;
    if (typeof ok !== 'boolean') return null;
    if (ok) {
        return { ok: true, result: (raw as any).result };
    }
    const error = (raw as any).error;
    if (!isPlainObject(error) || typeof error.message !== 'string') return null;
    const code = (error as any).code;
    const failureReason = readFailureReason(error);
    const logPath = (raw as any).logPath;
    return {
        ok: false,
        error: {
            message: error.message,
            ...(typeof code === 'string' ? { code } : {}),
            ...(failureReason ? { failureReason } : {}),
        },
        ...((typeof logPath === 'string') ? { logPath } : {}),
    };
}
