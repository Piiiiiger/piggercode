import { Platform } from 'react-native';

import { defaultKeyboardCommands } from './commands';
import { isTauriDesktop } from '@/utils/platform/tauri';
import {
    formatKeybindingLabel,
    matchKeybindingRule,
    parseKeybindingRule,
    readKeybindingRuleModifierShape,
    type KeybindingLabelStyle,
} from './bindings';
import type {
    KeyboardCommandId,
    KeyboardContext,
    KeyboardPlatform,
    KeyboardSurface,
    KeybindingRule,
    NormalizedKeyboardEvent,
} from './types';

export type KeyboardShortcutHandlers = Partial<Record<KeyboardCommandId, () => void>>;

export type KeyboardShortcutDispatcherOptions = Readonly<{
    enabled: boolean;
    enabledWhenDisabledCommandIds?: readonly KeyboardCommandId[];
    platform: KeyboardPlatform;
    surface?: KeyboardSurface;
    singleKeyShortcutsEnabled: boolean;
    disabledCommandIds: readonly string[];
    overrides: Readonly<Record<string, readonly KeybindingRule[]>>;
    handlers: KeyboardShortcutHandlers;
    getContext: () => KeyboardContext;
}>;

export type KeyboardShortcutLabelOptions = Readonly<{
    /** Whether the shortcuts are switched on (they are unless this says no); off, only the keys that still work get a label. */
    enabled?: boolean;
    enabledWhenDisabledCommandIds?: readonly KeyboardCommandId[];
    disabledCommandIds?: readonly string[];
    overrides?: Readonly<Record<string, readonly KeybindingRule[]>>;
    singleKeyShortcutsEnabled?: boolean;
    handlers?: KeyboardShortcutHandlers;
    context?: KeyboardContext;
    style?: KeybindingLabelStyle;
}>;

export type NativeHardwareKeyboardEventLike = Readonly<{
    key: string;
    code?: string;
    modifiers: Readonly<{
        shift: boolean;
        ctrl: boolean;
        meta: boolean;
        alt: boolean;
    }>;
    repeat: boolean;
}>;

export type NativeHardwareKeyboardAllowedEvent = Readonly<{
    key: string;
    modifiers: Readonly<{
        shift: boolean;
        ctrl: boolean;
        meta: boolean;
        alt: boolean;
    }>;
}>;

export type NativeHardwareKeyboardAllowlist = Readonly<{
    allowedEvents: readonly NativeHardwareKeyboardAllowedEvent[];
}>;

function isSingleKeyRule(rule: KeybindingRule): boolean {
    const parsed = parseKeybindingRule(rule);
    return parsed.mod !== true
        && parsed.alt !== true
        && parsed.ctrl !== true
        && parsed.meta !== true
        && parsed.shift !== true;
}

/** The keys that run a command: the user's own ones, or else the defaults. */
export function getCommandBindings(
    commandId: KeyboardCommandId,
    overrides: Readonly<Record<string, readonly KeybindingRule[]>>,
): readonly KeybindingRule[] {
    const override = overrides[commandId];
    const command = defaultKeyboardCommands.find((entry) => entry.id === commandId);
    const defaults = command?.defaultBindings ?? (command?.defaultBinding ? [command.defaultBinding] : []);
    if (override && override.length > 0) {
        // A key of the user's own works in text fields only where every default key of the command does.
        const worksInEditable = defaults.length > 0 && defaults.every((rule) => rule.allowInEditable === true);
        return override.map((rule) => (
            rule.allowInEditable == null && worksInEditable ? { ...rule, allowInEditable: true } : rule
        ));
    }
    return defaults;
}

/** Whether switching the shortcuts off takes this key from the command: all but the desktop app's own and the commands named. */
function isKeySwitchedOff(
    commandId: KeyboardCommandId,
    rule: KeybindingRule,
    options: Pick<KeyboardShortcutLabelOptions, 'enabled' | 'enabledWhenDisabledCommandIds'>,
): boolean {
    return options.enabled === false
        && rule.desktopAppOnly !== true
        && options.enabledWhenDisabledCommandIds?.includes(commandId) !== true;
}

export function isKeybindingRuleAvailable(
    rule: KeybindingRule,
    options: Readonly<{
        platform: KeyboardPlatform;
        surface: KeyboardSurface;
        singleKeyShortcutsEnabled: boolean;
    }>,
): boolean {
    const parsed = parseKeybindingRule(rule);
    if (
        parsed.platforms
        && !parsed.platforms.includes(options.platform)
        && !(options.surface === 'web' && parsed.platforms.includes('web'))
    ) {
        return false;
    }
    if (parsed.blockedSurfaces?.includes(options.surface)) return false;
    if (parsed.desktopAppOnly && !isTauriDesktop()) return false;
    if (!isNativeHardwareKeybindingAvailable(parsed, options.platform, options.surface)) return false;
    if (!options.singleKeyShortcutsEnabled && isSingleKeyRule(parsed)) return false;
    return true;
}

function isNativeHardwareLimitedPlatform(platform: KeyboardPlatform): boolean {
    return platform === 'ios' || platform === 'android';
}

function nativeAllowedEventForRule(
    rule: KeybindingRule,
    platform: KeyboardPlatform,
    surface: KeyboardSurface,
): NativeHardwareKeyboardAllowedEvent | null {
    if (surface !== 'native' || !isNativeHardwareLimitedPlatform(platform)) return {
        key: '',
        modifiers: { shift: false, ctrl: false, meta: false, alt: false },
    };
    const parsed = parseKeybindingRule(rule);
    if (parsed.allowInEditable !== true) return null;
    const key = parsed.code === 'Enter' || parsed.code === 'NumpadEnter' || parsed.key === 'Enter'
        ? 'Enter'
        : parsed.code === 'Escape' || parsed.key === 'Escape'
          ? 'Escape'
          : null;
    if (!key) return null;
    const modifiers = readKeybindingRuleModifierShape(parsed, platform);
    if (key === 'Enter' && !modifiers.shift && !modifiers.ctrl && !modifiers.meta) return null;
    if (key === 'Enter' && modifiers.alt) return null;
    if (key === 'Escape' && modifiers.alt) return null;
    return { key, modifiers };
}

function isNativeHardwareKeybindingAvailable(
    rule: KeybindingRule,
    platform: KeyboardPlatform,
    surface: KeyboardSurface,
): boolean {
    if (surface !== 'native' || !isNativeHardwareLimitedPlatform(platform)) return true;
    return nativeAllowedEventForRule(rule, platform, surface) != null;
}

function nativeAllowedEventKey(event: NativeHardwareKeyboardAllowedEvent): string {
    return [
        event.key,
        event.modifiers.shift ? 'shift' : '',
        event.modifiers.ctrl ? 'ctrl' : '',
        event.modifiers.meta ? 'meta' : '',
        event.modifiers.alt ? 'alt' : '',
    ].join(':');
}

export function buildNativeHardwareKeyboardAllowlist(options: Readonly<{
    enabled: boolean;
    platform: KeyboardPlatform;
    surface: KeyboardSurface;
    singleKeyShortcutsEnabled: boolean;
    disabledCommandIds: readonly string[];
    overrides: Readonly<Record<string, readonly KeybindingRule[]>>;
    handlers: KeyboardShortcutHandlers;
    getContext: () => KeyboardContext;
}>): NativeHardwareKeyboardAllowlist | null {
    if (!options.enabled || options.surface !== 'native' || !isNativeHardwareLimitedPlatform(options.platform)) return null;
    const context = options.getContext();
    const allowedEventsByKey = new Map<string, NativeHardwareKeyboardAllowedEvent>();
    for (const command of defaultKeyboardCommands) {
        const handler = options.handlers[command.id];
        if (!handler) continue;
        if (options.disabledCommandIds.includes(command.id)) continue;
        if (command.when && !command.when(context)) continue;
        for (const rule of getCommandBindings(command.id, options.overrides)) {
            if (!isKeybindingRuleAvailable(rule, {
                platform: options.platform,
                surface: options.surface,
                singleKeyShortcutsEnabled: options.singleKeyShortcutsEnabled,
            })) continue;
            const allowedEvent = nativeAllowedEventForRule(rule, options.platform, options.surface);
            if (!allowedEvent) continue;
            allowedEventsByKey.set(nativeAllowedEventKey(allowedEvent), allowedEvent);
        }
    }
    const allowedEvents = Array.from(allowedEventsByKey.values());
    return allowedEvents.length > 0 ? { allowedEvents } : null;
}

export function createKeyboardShortcutDispatcher(options: KeyboardShortcutDispatcherOptions) {
    return (event: NormalizedKeyboardEvent): boolean => {
        const surface = options.surface ?? 'native';
        const context = options.getContext();
        for (const command of defaultKeyboardCommands) {
            const handler = options.handlers[command.id];
            if (!handler) continue;
            if (options.disabledCommandIds.includes(command.id)) continue;
            if (command.when && !command.when(context)) continue;

            for (const rule of getCommandBindings(command.id, options.overrides)) {
                if (isKeySwitchedOff(command.id, rule, options)) continue;
                if (!isKeybindingRuleAvailable(rule, {
                    platform: options.platform,
                    surface,
                    singleKeyShortcutsEnabled: options.singleKeyShortcutsEnabled,
                })) continue;
                if (!matchKeybindingRule(parseKeybindingRule(rule), event, {
                    platform: options.platform,
                    surface,
                    context,
                })) continue;
                handler();
                return true;
            }
        }
        return false;
    };
}

export function normalizeNativeHardwareKeyboardEvent(event: NativeHardwareKeyboardEventLike): NormalizedKeyboardEvent {
    return {
        key: event.key,
        code: event.code ?? '',
        altKey: event.modifiers.alt,
        ctrlKey: event.modifiers.ctrl,
        metaKey: event.modifiers.meta,
        shiftKey: event.modifiers.shift,
        repeat: event.repeat,
        isComposing: false,
    };
}

export function normalizeKeyboardEvent(event: KeyboardEvent): NormalizedKeyboardEvent {
    return {
        key: event.key,
        code: event.code,
        altKey: event.altKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
        repeat: event.repeat,
        isComposing: event.isComposing === true,
    };
}

function isAppleWebPlatform(): boolean {
    if (typeof navigator === 'undefined') return false;
    return /Mac|iPhone|iPad|iPod/i.test(navigator.platform);
}

export function resolveKeyboardPlatform(): KeyboardPlatform {
    if (Platform.OS === 'ios') return 'ios';
    if (Platform.OS === 'android') return 'android';
    if (Platform.OS === 'web') return isAppleWebPlatform() ? 'macos' : 'windows';
    return 'linux';
}

export function readKeyboardContextFromEventTarget(target: unknown): KeyboardContext {
    const element = target as HTMLElement | null;
    const tagName = String(element?.tagName ?? '').toLowerCase();
    const isEditableTarget = tagName === 'input'
        || tagName === 'textarea'
        || tagName === 'select'
        || element?.isContentEditable === true
        || element?.getAttribute?.('role') === 'textbox'
        || element?.closest?.('[contenteditable="true"], [role="textbox"], [data-keyboard-shortcuts-owned="true"]') != null;
    return {
        isEditableTarget,
        isComposing: false,
    };
}

export function buildKeyboardShortcutLabels(
    platform: KeyboardPlatform,
    surface: KeyboardSurface = 'native',
    options: KeyboardShortcutLabelOptions = {},
): Partial<Record<KeyboardCommandId, string>> {
    return Object.fromEntries(
        defaultKeyboardCommands
            .filter((command) => !options.disabledCommandIds?.includes(command.id))
            .filter((command) => !options.handlers || Boolean(options.handlers[command.id]))
            .filter((command) => !options.context || !command.when || command.when(options.context))
            .map((command) => {
                const binding = getCommandBindings(command.id, options.overrides ?? {})
                    .find((rule) => !isKeySwitchedOff(command.id, rule, options) && isKeybindingRuleAvailable(rule, {
                        platform,
                        surface,
                        singleKeyShortcutsEnabled: options.singleKeyShortcutsEnabled !== false,
                    }));
                return binding ? [command.id, formatKeybindingLabel(binding, platform, options.style)] : null;
            })
            .filter((entry): entry is [KeyboardCommandId, string] => entry != null),
    ) as Partial<Record<KeyboardCommandId, string>>;
}
