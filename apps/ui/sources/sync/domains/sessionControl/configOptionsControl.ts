import type { AgentId } from '@/agents/catalog/catalog';
import type { Metadata } from '@/sync/domains/state/storageTypes';
import { t, type TranslationKeyNoParams } from '@/text';

import {
    readSessionConfigOptionOverridesState,
    readSessionConfigOptionsState,
    matchesSessionControlProvider,
    readSessionModelsState,
    readSessionModesState,
} from './readSessionControlMetadata';
import {
    readNonBlankSessionControlIdentifier,
    readSessionControlValueId,
} from './opaqueIdentifiers';

export type SessionConfigOptionValueId = string;

function normalizeValueId(raw: unknown): SessionConfigOptionValueId | null {
    return readSessionControlValueId(raw);
}

/**
 * Options the machines name in English, by option id and by the ids of their choices. The levels of
 * `reasoning_effort` keep the names the command line programs use for them.
 */
const CONFIG_OPTION_TEXT_KEYS: Readonly<Record<string, Readonly<{
    name?: TranslationKeyNoParams;
    description?: TranslationKeyNoParams;
    choices?: Readonly<Record<string, TranslationKeyNoParams>>;
}>>> = {
    reasoning_effort: { name: 'agentInput.model.options.thinking' },
    service_tier: {
        name: 'agentInput.model.options.speed',
        choices: { standard: 'agentInput.model.options.speedStandard', fast: 'agentInput.model.options.speedFast' },
    },
    ultracode: { description: 'agentInput.model.options.ultracodeDescription' },
};

function normalizeConfigOptionChoiceDisplayName(params: Readonly<{
    optionId: string;
    value: SessionConfigOptionValueId;
    name: string;
}>): string {
    const textKey = CONFIG_OPTION_TEXT_KEYS[params.optionId]?.choices?.[params.value];
    if (textKey) return t(textKey);
    const normalizedName = params.name.trim().toLowerCase().replace(/[\s_-]+/g, '-');
    if (normalizedName === 'extra-high') return 'XHigh';
    const normalizedId = params.optionId.trim().toLowerCase().replace(/[\s_-]+/g, '-');
    if (normalizedId === 'fast' && params.value === 'true' && (normalizedName === 'on' || normalizedName === 'true')) {
        return 'Fast';
    }
    return params.name;
}

export type SessionConfigOptionSelectOption = Readonly<{
    value: SessionConfigOptionValueId;
    name: string;
    description?: string;
}>;

export type SessionConfigOption = Readonly<{
    id: string;
    name: string;
    description?: string;
    category?: string;
    type: string;
    currentValue: SessionConfigOptionValueId;
    options?: readonly SessionConfigOptionSelectOption[];
}>;

export type SessionConfigOptionControl = Readonly<{
    option: SessionConfigOption;
    requestedValue?: SessionConfigOptionValueId;
    effectiveValue: SessionConfigOptionValueId;
    isPending: boolean;
}>;

function resolveRequestedValue(
    option: SessionConfigOption,
    rawValue: unknown,
): SessionConfigOptionValueId | undefined {
    const requestedValue = normalizeValueId(rawValue);
    if (!requestedValue) return undefined;
    if (option.options?.length) {
        return option.options.some((entry) => entry.value === requestedValue)
            ? requestedValue
            : undefined;
    }
    return requestedValue;
}

export function normalizeSessionConfigOptionsArray(raw: unknown): SessionConfigOption[] | null {
    if (!Array.isArray(raw) || raw.length === 0) return null;

    const parsed: SessionConfigOption[] = [];
    type RawConfigOptionChoice = Record<string, unknown>;
    for (const entry of raw) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const rec = entry as Record<string, unknown>;
        const id = readNonBlankSessionControlIdentifier(rec.id) ?? '';
        const name = typeof rec.name === 'string' ? rec.name.trim() : '';
        const type = typeof rec.type === 'string' ? rec.type.trim() : '';
        if (!id || !name || !type) continue;

        const currentValue = normalizeValueId(rec.currentValue);
        if (!currentValue) continue;

        const options = Array.isArray(rec.options)
            ? rec.options
                .filter((option: unknown): option is RawConfigOptionChoice =>
                    Boolean(option && typeof option === 'object' && !Array.isArray(option))
                )
                .map((option: RawConfigOptionChoice) => {
                    const value = normalizeValueId(option.value);
                    const optionName = typeof option.name === 'string' ? option.name.trim() : '';
                    if (!value || !optionName) return null;
                    const description = typeof option.description === 'string' ? option.description.trim() : '';
                    return {
                        value,
                        name: normalizeConfigOptionChoiceDisplayName({ optionId: id, value, name: optionName }),
                        ...(description ? { description } : {}),
                    };
                })
                .filter(
                    (option: NonNullable<SessionConfigOption['options']>[number] | null): option is NonNullable<SessionConfigOption['options']>[number] =>
                        option !== null
                )
            : undefined;

        const description = typeof rec.description === 'string' ? rec.description.trim() : '';
        const category = typeof rec.category === 'string' ? rec.category.trim() : '';
        parsed.push({
            id,
            name,
            type,
            currentValue,
            ...(description ? { description } : {}),
            ...(category ? { category } : {}),
            ...(options && options.length > 0 ? { options } : {}),
        } satisfies SessionConfigOption);
    }

    return parsed.length > 0 ? parsed : null;
}

export function isBooleanConfigOptionType(type: string): boolean {
    return type === 'boolean' || type === 'bool' || type === 'toggle';
}

export function shouldRenderConfigOptionAsBooleanSwitch(option: Readonly<{
    id: string;
    type: string;
    options?: readonly unknown[];
}>): boolean {
    if (!isBooleanConfigOptionType(option.type)) return false;
    const normalizedId = option.id.trim().toLowerCase().replace(/[\s_-]+/g, '-');
    return !(normalizedId === 'fast' && (option.options?.length ?? 0) >= 2);
}

export function resolveBooleanConfigOptionToggleValues(option: SessionConfigOption): Readonly<{
    offValue: SessionConfigOptionValueId;
    onValue: SessionConfigOptionValueId;
}> {
    const optionValues = Array.isArray(option.options)
        ? option.options
            .map((entry) => normalizeValueId(entry.value))
            .filter((value): value is SessionConfigOptionValueId => value !== null)
        : [];

    if (optionValues.length >= 2) {
        return {
            offValue: optionValues[0],
            onValue: optionValues[1],
        };
    }

    return {
        offValue: 'false',
        onValue: 'true',
    };
}

export function resolveBooleanConfigOptionValue(option: SessionConfigOption, value: SessionConfigOptionValueId): boolean {
    const { onValue } = resolveBooleanConfigOptionToggleValues(option);
    return value === onValue;
}

export function resolveBooleanConfigOptionNextValue(option: SessionConfigOption, enabled: boolean): SessionConfigOptionValueId {
    const { offValue, onValue } = resolveBooleanConfigOptionToggleValues(option);
    return enabled ? onValue : offValue;
}

function buildSessionConfigOptionControls(params: Readonly<{
    configOptions: ReadonlyArray<{
        id: string;
        name: string;
        description?: string;
        category?: string;
        type: string;
        currentValue: unknown;
        options?: ReadonlyArray<{
            value: unknown;
            name: string;
            description?: string;
        }>;
    }>;
    overrides?: Readonly<Record<string, Readonly<{ value: unknown }>>> | null;
    hideModeOption: boolean;
    hideModelOption: boolean;
}>): SessionConfigOptionControl[] | null {

    const controls: SessionConfigOptionControl[] = [];

    for (const entry of params.configOptions) {
        const id = readNonBlankSessionControlIdentifier(entry.id) ?? '';
        const name = entry.name.trim();
        const type = entry.type.trim();
        if (!id || !name || !type) continue;

        if (params.hideModeOption && id === 'mode') continue;
        if (params.hideModelOption && (id === 'models' || id === 'model')) continue;
        const category = typeof entry.category === 'string' ? entry.category.trim() : '';
        const normalizedCategory = category.toLowerCase().replace(/[\s_-]+/g, '-');
        if (params.hideModelOption && normalizedCategory === 'model-config') continue;

        const currentValue = normalizeValueId(entry.currentValue);
        if (!currentValue) continue;

        const optionsRaw = Array.isArray(entry.options) ? entry.options : [];
        const options = optionsRaw
            .map((opt) => {
                const value = normalizeValueId(opt.value);
                const optName = opt.name.trim();
                if (!value || !optName) return null;
                const optDescription = typeof opt.description === 'string' ? opt.description.trim() : '';
                return { value, name: normalizeConfigOptionChoiceDisplayName({ optionId: id, value, name: optName }), ...(optDescription ? { description: optDescription } : {}) };
            })
            .filter((value): value is SessionConfigOptionSelectOption => value !== null);

        const textKeys = CONFIG_OPTION_TEXT_KEYS[id];
        const description = textKeys?.description
            ? t(textKeys.description)
            : typeof entry.description === 'string' ? entry.description.trim() : '';
        const option: SessionConfigOption = {
            id,
            name: textKeys?.name ? t(textKeys.name) : name,
            type,
            currentValue,
            ...(description ? { description } : {}),
            ...(category ? { category } : {}),
            ...(options.length > 0 ? { options } : {}),
        };

        const requestedValue = resolveRequestedValue(option, params.overrides?.[id]?.value);
        const effectiveValue = requestedValue ?? currentValue;
        const isPending = requestedValue !== undefined && requestedValue !== currentValue;

        controls.push({
            option,
            ...(requestedValue !== undefined ? { requestedValue } : {}),
            effectiveValue,
            isPending,
        });
    }

    return controls.length > 0 ? controls : null;
}

export function computeSessionConfigOptionControls(params: {
    agentId: AgentId;
    metadata: Metadata | null | undefined;
}): SessionConfigOptionControl[] | null {
    const state = readSessionConfigOptionsState(params.metadata);
    if (!state) return null;
    if (!matchesSessionControlProvider({ ...params, provider: state.provider })) return null;
    if (state.configOptions.length === 0) return null;

    const sessionModes = readSessionModesState(params.metadata);
    const hasDedicatedModeControl = sessionModes && matchesSessionControlProvider({ ...params, provider: sessionModes.provider }) && sessionModes.availableModes.length > 0;

    const sessionModels = readSessionModelsState(params.metadata);
    const hasDedicatedModelControl =
        sessionModels && matchesSessionControlProvider({ ...params, provider: sessionModels.provider }) && sessionModels.availableModels.length > 0;

    const overrides = readSessionConfigOptionOverridesState(params.metadata);
    return buildSessionConfigOptionControls({
        configOptions: state.configOptions,
        overrides: overrides?.overrides ?? null,
        hideModeOption: Boolean(hasDedicatedModeControl),
        hideModelOption: Boolean(hasDedicatedModelControl),
    });
}

export function computeSessionConfigOptionControlsForProvider(params: Readonly<{
    providerId: string;
    configOptions: ReadonlyArray<SessionConfigOption> | null | undefined;
    overrides?: Readonly<Record<string, Readonly<{ value: unknown }>>> | null;
    hideModeOption?: boolean;
    hideModelOption?: boolean;
}>): SessionConfigOptionControl[] | null {
    if (!Array.isArray(params.configOptions) || params.configOptions.length === 0) return null;
    return buildSessionConfigOptionControls({
        configOptions: params.configOptions,
        overrides: params.overrides ?? null,
        hideModeOption: params.hideModeOption ?? false,
        hideModelOption: params.hideModelOption ?? false,
    });
}

export function computeSessionConfigOptionControlsFromOverride(params: Readonly<{
    agentId: AgentId;
    configOptions: ReadonlyArray<SessionConfigOption> | null | undefined;
    overrides?: Readonly<Record<string, Readonly<{ value: unknown }>>> | null;
}>): SessionConfigOptionControl[] | null {
    return computeSessionConfigOptionControlsForProvider({
        providerId: params.agentId,
        configOptions: params.configOptions,
        overrides: params.overrides ?? null,
    });
}
