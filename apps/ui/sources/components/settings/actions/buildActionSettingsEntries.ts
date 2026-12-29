import {
    listActionSpecs,
    type ActionId,
    type ActionsSettingsV1,
} from '@piggercode/protocol';

import {
    getActionSettingsTargetSelected,
    isMcpTarget,
    isVoiceTargetId,
    listActionSettingsTargetDefinitions,
    type ActionSettingsTargetCategory,
    type ActionSettingsTargetDefinition,
    type ActionSettingsTargetId,
} from './actionSettingsTargets';
import type { TranslationKey } from '@/text';
import { actionTextKeys } from '@/sync/domains/settings/actionTexts';

export type ActionSettingsAvailability = Readonly<{
    memorySearchEnabled: boolean;
    voiceEnabled: boolean;
    sessionHandoffEnabled: boolean;
    mcpServersEnabled: boolean;
}>;

export type ActionSettingsTargetState = 'on' | 'off' | 'unavailable';

export type ActionSettingsTargetEntry = Readonly<{
    id: ActionSettingsTargetId;
    titleKey: ActionSettingsTargetDefinition['titleKey'];
    subtitleKey: ActionSettingsTargetDefinition['subtitleKey'];
    icon: string;
    category: ActionSettingsTargetCategory;
    state: ActionSettingsTargetState;
    selected: boolean;
    reasonKey?: Extract<TranslationKey, `settingsActions.reasons.${string}`>;
}>;

type ActionSettingsReasonKey = Extract<TranslationKey, `settingsActions.reasons.${string}`>;

export type ActionSettingsEntry = Readonly<{
    actionId: ActionId;
    title: string;
    description: string;
    enabled: boolean;
    targets: readonly ActionSettingsTargetEntry[];
}>;

type BuildActionSettingsEntriesParams = Readonly<{
    query: string;
    settings: ActionsSettingsV1;
    availability: ActionSettingsAvailability;
    translate?: ((key: TranslationKey) => string) | undefined;
}>;

function normalizeQuery(query: string): string {
    return query.trim().toLowerCase();
}

function matchesSearchText(searchText: string, normalizedQuery: string): boolean {
    if (normalizedQuery.length === 0) {
        return true;
    }
    if (searchText.includes(normalizedQuery)) {
        return true;
    }

    const queryTokens = normalizedQuery.split(/\s+/).filter((token) => token.length > 0);
    return queryTokens.every((token) => searchText.includes(token));
}

function buildSearchText(params: Readonly<{
    actionId: ActionId;
    title: string;
    description: string;
    targetDefinitions: readonly ActionSettingsTargetDefinition[];
    translate: (key: TranslationKey) => string;
}>): string {
    const parts = [
        params.actionId,
        params.title,
        params.description,
        ...params.targetDefinitions.map((target) => (
            `${target.id} ${params.translate(target.titleKey)} ${params.translate(target.subtitleKey)}`
        )),
    ];
    return parts.join(' ').trim().toLowerCase();
}

function getActionAvailabilityReasonKey(
    actionId: ActionId,
    availability: ActionSettingsAvailability,
): ActionSettingsReasonKey | null {
    if (!availability.memorySearchEnabled && actionId === 'memory.search') {
        return 'settingsActions.reasons.memorySearchFeature';
    }
    if (!availability.sessionHandoffEnabled && actionId === 'session.handoff') {
        return 'settingsActions.reasons.sessionHandoffFeature';
    }
    return null;
}

function getTargetAvailabilityReasonKey(params: Readonly<{
    targetId: ActionSettingsTargetId;
    availability: ActionSettingsAvailability;
}>): ActionSettingsReasonKey | null {
    if (isVoiceTargetId(params.targetId) && !params.availability.voiceEnabled) {
        return 'settingsActions.reasons.voiceFeature';
    }

    if (isMcpTarget(params.targetId) && !params.availability.mcpServersEnabled) {
        return 'settingsActions.reasons.mcpFeature';
    }

    return null;
}

function buildTargetEntries(params: Readonly<{
    actionId: ActionId;
    settings: ActionsSettingsV1;
    availability: ActionSettingsAvailability;
}>): readonly ActionSettingsTargetEntry[] {
    const actionLevelReasonKey = getActionAvailabilityReasonKey(params.actionId, params.availability);

    return listActionSettingsTargetDefinitions(listActionSpecs().find((spec) => spec.id === params.actionId)!)
        .map((target) => {
            const selected = getActionSettingsTargetSelected({
                settings: params.settings,
                actionId: params.actionId,
                targetId: target.id,
            });
            const targetLevelReasonKey = getTargetAvailabilityReasonKey({
                targetId: target.id,
                availability: params.availability,
            });
            const reasonKey = actionLevelReasonKey ?? targetLevelReasonKey ?? undefined;

            return {
                id: target.id,
                titleKey: target.titleKey,
                subtitleKey: target.subtitleKey,
                icon: target.icon,
                category: target.category,
                state: reasonKey ? 'unavailable' : (selected ? 'on' : 'off'),
                selected,
                reasonKey,
            } satisfies ActionSettingsTargetEntry;
        });
}

export function buildActionSettingsEntries(params: BuildActionSettingsEntriesParams): readonly ActionSettingsEntry[] {
    const normalizedQuery = normalizeQuery(params.query);
    const translate = params.translate ?? ((key: TranslationKey) => key);

    return listActionSpecs()
        .map((spec) => {
            const targetDefinitions = listActionSettingsTargetDefinitions(spec);
            const textKeys = actionTextKeys(spec.id);
            const title = translate(textKeys.title);
            const description = translate(textKeys.description);
            return {
                actionId: spec.id,
                title,
                description,
                enabled: params.settings.actions[spec.id]?.enabled !== false,
                searchText: buildSearchText({
                    actionId: spec.id,
                    title,
                    description,
                    targetDefinitions,
                    translate,
                }),
                targets: buildTargetEntries({
                    actionId: spec.id,
                    settings: params.settings,
                    availability: params.availability,
                }),
            };
        })
        .filter((entry) => entry.targets.length > 0 && matchesSearchText(entry.searchText, normalizedQuery))
        .sort((left, right) => left.title.localeCompare(right.title))
        .map(({ searchText: _searchText, ...entry }) => entry);
}
