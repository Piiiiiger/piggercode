import * as React from 'react';

import { AgentIcon } from '@/agents/registry/AgentIcon';
import { getAgentPickerIconScale } from '@/agents/registry/registryUi';
import type { ResolvedBackendCatalogEntry } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import type {
    AgentInputChipPickerOption,
    AgentInputChipPickerOptionRailAction,
} from '@/components/sessions/agentInput/components/AgentInputChipPickerTypes';
import { sortItemsByFavoriteTargetKey } from '@/sync/domains/sessionAuthoring/favoriteBackendTargets';

const AGENT_PICKER_ICON_SIZE = 12;

export type SessionAgentPickerOptionBehavior = Pick<
    AgentInputChipPickerOption,
    | 'closeOnSelectImmediate'
    | 'onSelectImmediate'
    | 'renderDetailContent'
    | 'deferRenderDetailContent'
    | 'deferredDetailContentCacheKey'
    | 'preserveFocusOnExternalSelectionChange'
    | 'detailTitle'
    | 'detailDescription'
    | 'detailActionLabel'
    | 'onDetailAction'
>;

export type SessionAgentPickerOptionContext = Readonly<{
    entry: ResolvedBackendCatalogEntry;
    favorite: boolean;
}>;

type BuildSessionAgentPickerOptionsParams = Readonly<{
    entries: readonly ResolvedBackendCatalogEntry[];
    favoriteBackendTargetKeys?: ReadonlyArray<string>;
    /** Rows that precede the Agent catalog, such as the favorite-models view. */
    leadingOptions?: ReadonlyArray<AgentInputChipPickerOption>;
    /** De-emphasizes a row that stays inspectable. */
    isMuted: (entry: ResolvedBackendCatalogEntry) => boolean;
    resolveRailAction?: (context: SessionAgentPickerOptionContext) => AgentInputChipPickerOptionRailAction | undefined;
    resolveBehavior: (context: SessionAgentPickerOptionContext) => SessionAgentPickerOptionBehavior;
}>;

export function resolveSessionAgentPickerOptionIcon(entry: ResolvedBackendCatalogEntry): React.ReactNode {
    // Every catalog entry resolves to an Agent mark, so there is no identity-less row to fall back for.
    return (
        <AgentIcon
            agentId={entry.iconAgentId}
            size={AGENT_PICKER_ICON_SIZE}
            style={{ transform: [{ scale: getAgentPickerIconScale(entry.iconAgentId) }] }}
        />
    );
}

/**
 * Projects Agent catalog entries into the shared chip-picker option shape.
 *
 * This is the single option/detail composition behind every Agent picker surface:
 * New Session, the in-session composer picker, and fork/source-context authoring.
 * Favorites lead, then applicable rows, then de-emphasized rows, so the eye lands on
 * what can actually be chosen first.
 */
export function buildSessionAgentPickerOptions(
    params: BuildSessionAgentPickerOptionsParams,
): ReadonlyArray<AgentInputChipPickerOption> {
    const favoriteBackendTargetKeys = params.favoriteBackendTargetKeys ?? [];
    const favoriteBackendTargetKeySet = new Set(favoriteBackendTargetKeys);
    const sortedEntries = sortItemsByFavoriteTargetKey(
        params.entries,
        favoriteBackendTargetKeys,
        (entry) => entry.targetKey,
    );

    const available: AgentInputChipPickerOption[] = [];
    const muted: AgentInputChipPickerOption[] = [];

    for (const entry of sortedEntries) {
        const context: SessionAgentPickerOptionContext = {
            entry,
            favorite: favoriteBackendTargetKeySet.has(entry.targetKey),
        };
        const option: AgentInputChipPickerOption = {
            id: entry.targetKey,
            label: entry.title,
            icon: resolveSessionAgentPickerOptionIcon(entry),
            muted: params.isMuted(entry),
            railAction: params.resolveRailAction?.(context),
            ...params.resolveBehavior(context),
        };

        (option.muted ? muted : available).push(option);
    }

    return [
        ...(params.leadingOptions ?? []),
        ...available,
        ...muted,
    ];
}
