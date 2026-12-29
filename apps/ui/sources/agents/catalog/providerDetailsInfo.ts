import type { AgentModelDescriptor } from '@piggercode/agents';

export function buildCatalogModelList(input: Readonly<{
    defaultMode: string;
    allowedModes: readonly string[];
    staticModels?: readonly AgentModelDescriptor[];
}>): string[] {
    const out: string[] = [];
    const staticNamesById = new Map(
        (input.staticModels ?? [])
            .filter((model) => typeof model.id === 'string' && model.id.trim().length > 0 && typeof model.name === 'string' && model.name.trim().length > 0)
            .map((model) => [model.id.trim(), model.name] as const),
    );
    if (input.defaultMode.trim().length > 0) {
        out.push(staticNamesById.get(input.defaultMode) ?? input.defaultMode);
    }
    for (const mode of input.allowedModes) {
        if (typeof mode !== 'string' || mode.trim().length === 0) continue;
        const normalized = mode.trim();
        const label = staticNamesById.get(normalized) ?? normalized;
        if (out.includes(label)) continue;
        out.push(label);
    }
    return out;
}
