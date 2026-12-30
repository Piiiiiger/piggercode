import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import type { ResolvedBackendCatalogEntry } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';

import { buildSessionAgentPickerOptions } from './buildSessionAgentPickerOptions';

vi.mock('@/agents/registry/AgentIcon', () => ({
    AgentIcon: (props: Record<string, unknown>) => React.createElement('AgentIcon', props),
}));

vi.mock('@/agents/registry/registryUi', () => ({
    getAgentPickerIconScale: () => 1,
}));

function entry(
    agentId: string,
    overrides: Partial<ResolvedBackendCatalogEntry> = {},
): ResolvedBackendCatalogEntry {
    return {
        target: { kind: 'builtInAgent', agentId } as ResolvedBackendCatalogEntry['target'],
        targetKey: `builtInAgent:${agentId}`,
        family: 'builtInAgent',
        providerAgentId: agentId as ResolvedBackendCatalogEntry['providerAgentId'],
        builtInAgentId: agentId as ResolvedBackendCatalogEntry['builtInAgentId'],
        iconAgentId: agentId as ResolvedBackendCatalogEntry['iconAgentId'],
        title: agentId,
        subtitle: null,
        ...overrides,
    };
}

describe('buildSessionAgentPickerOptions', () => {
    it('leads with favorites, then applicable rows, then de-emphasized rows', () => {
        const options = buildSessionAgentPickerOptions({
            entries: [entry('claude'), entry('agy'), entry('codex')],
            favoriteBackendTargetKeys: ['builtInAgent:codex'],
            leadingOptions: [{ id: 'favorite-models', label: 'Favorites' }],
            isMuted: (candidate) => candidate.providerAgentId === 'claude',
            resolveBehavior: () => ({}),
        });

        expect(options.map((option) => option.id)).toEqual([
            'favorite-models',
            'builtInAgent:codex',
            'builtInAgent:agy',
            'builtInAgent:claude',
        ]);
    });

    it('carries the caller-owned emphasis and behavior onto each row', () => {
        const onSelectImmediate = vi.fn();
        const [codexOption, claudeOption] = buildSessionAgentPickerOptions({
            entries: [entry('codex'), entry('claude')],
            isMuted: (candidate) => candidate.providerAgentId === 'claude',
            resolveBehavior: ({ entry: candidate }) => ({
                closeOnSelectImmediate: false,
                onSelectImmediate: () => onSelectImmediate(candidate.targetKey),
            }),
        });

        expect(codexOption).toMatchObject({ id: 'builtInAgent:codex', label: 'codex', muted: false, closeOnSelectImmediate: false });
        expect(claudeOption).toMatchObject({ id: 'builtInAgent:claude', label: 'claude', muted: true });

        claudeOption?.onSelectImmediate?.();
        expect(onSelectImmediate.mock.calls).toEqual([['builtInAgent:claude']]);
    });

    it('reports whether a row is a favorite so callers can render its rail action', () => {
        const railActionContexts: Array<Readonly<{ id: string; favorite: boolean }>> = [];
        buildSessionAgentPickerOptions({
            entries: [entry('claude'), entry('codex')],
            favoriteBackendTargetKeys: ['builtInAgent:codex'],
            isMuted: () => false,
            resolveRailAction: ({ entry: candidate, favorite }) => {
                railActionContexts.push({ id: candidate.targetKey, favorite });
                return undefined;
            },
            resolveBehavior: () => ({}),
        });

        expect(railActionContexts).toEqual([
            { id: 'builtInAgent:codex', favorite: true },
            { id: 'builtInAgent:claude', favorite: false },
        ]);
    });

});
