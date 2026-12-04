import type { Metadata } from '@/api/types';
import type { EnhancedMode } from '../loop';
import type { ClaudeModelEffortLevelsTracker } from '../models/claudeModelEffortLevelsTracker';
import {
    resolveClaudeInstalledRuntimeSessionOptions,
    type ClaudeInstalledRuntimeCapabilities,
} from '../sessionControls/probeClaudeInstalledRuntimeCapabilities';
import { adoptReasoningEffortOverrideFromMetadata } from '../utils/adoptReasoningEffortOverrideFromMetadata';
import { adoptUltracodeOverrideFromMetadata } from '../utils/adoptUltracodeOverride';

/** Refresh the initial terminal mode at the session-readiness boundary, before native launch. */
export async function prepareClaudeUnifiedTerminalInitialMode(params: Readonly<{
    initialMode: EnhancedMode;
    modelEffortTracker: ClaudeModelEffortLevelsTracker;
    modelId: unknown;
    getMetadataSnapshot: () => Metadata | null | undefined;
    readReasoningEffortState: () => Readonly<{ value: string | undefined; updatedAt: number }>;
    readUltracodeState: () => Readonly<{ value: boolean | undefined; updatedAt: number }>;
    installedRuntimeCapabilities: ClaudeInstalledRuntimeCapabilities;
}>): Promise<Readonly<{
    modelId: string;
    reasoningEffort: string | undefined;
    reasoningEffortUpdatedAt: number;
    ultracode: boolean | undefined;
    ultracodeUpdatedAt: number;
}>> {
    const modelId = typeof params.modelId === 'string' ? params.modelId.trim() : '';
    await params.modelEffortTracker.refresh(modelId);
    params.initialMode.model = modelId || undefined;
    params.initialMode.modelEffortLevels = params.modelEffortTracker.getLevels();
    params.initialMode.modelEffortLevelsModelId = params.modelEffortTracker.getModelId();
    // Empty Resume has no user message to seed its launch controls. Read the same durable
    // intent and timestamp state as the message path after capability evidence has settled.
    const metadata = params.getMetadataSnapshot();
    const current = params.readReasoningEffortState();
    const adopted = adoptReasoningEffortOverrideFromMetadata({
        currentValueId: current.value ?? null,
        currentUpdatedAt: current.updatedAt,
        metadata,
    });
    const reasoningEffort = adopted.valueId ?? undefined;
    const currentUltracode = params.readUltracodeState();
    const adoptedUltracode = adoptUltracodeOverrideFromMetadata({
        currentValue: currentUltracode.value ?? null,
        currentUpdatedAt: currentUltracode.updatedAt,
        metadata,
    });
    const ultracode = adoptedUltracode.value ?? undefined;
    const admitted = resolveClaudeInstalledRuntimeSessionOptions(
        { reasoningEffort, ultracode },
        params.installedRuntimeCapabilities,
    );
    params.initialMode.reasoningEffort = admitted.reasoningEffort;
    params.initialMode.ultracode = admitted.ultracode;
    return {
        modelId,
        reasoningEffort,
        reasoningEffortUpdatedAt: adopted.updatedAt,
        ultracode,
        ultracodeUpdatedAt: adoptedUltracode.updatedAt,
    };
}
