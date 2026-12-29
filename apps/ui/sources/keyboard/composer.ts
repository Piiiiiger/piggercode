import { Platform } from 'react-native';

import { createKeyboardShortcutDispatcher } from './runtime';
import type { KeyboardPlatform, KeybindingRule } from './types';

export type ComposerKeyEvent = Readonly<{
    key: string;
    code?: string;
    shiftKey?: boolean;
    altKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    repeat?: boolean;
    isComposing?: boolean;
    platformOS?: string;
    webPlatform?: string;
}>;

export type ComposerEnterAction = 'send';

export type ComposerShortcutSettings = Readonly<{
    keyboardShortcutsV2Enabled: boolean;
    keyboardSingleKeyShortcutsEnabled: boolean;
    keyboardShortcutDisabledCommandIdsV1: readonly string[];
    keyboardShortcutOverridesV1: Readonly<Record<string, readonly KeybindingRule[]>>;
}>;

function readNavigatorPlatform(): string | undefined {
    const navigatorLike = (globalThis as { navigator?: { platform?: string; userAgent?: string } }).navigator;
    return navigatorLike?.platform ?? navigatorLike?.userAgent;
}

export function isAppleKeyboardPlatform(input: Readonly<{
    platformOS?: string;
    webPlatform?: string;
}> = {}): boolean {
    const platformOS = input.platformOS ?? Platform.OS;
    if (platformOS === 'ios') return true;
    if (platformOS === 'macos') return true;
    if (platformOS !== 'web') return false;

    const webPlatform = input.webPlatform ?? readNavigatorPlatform() ?? '';
    return /(Mac|iPhone|iPad|iPod)/i.test(webPlatform);
}

function resolveComposerKeyboardPlatform(input: Readonly<{
    platformOS?: string;
    webPlatform?: string;
}>): KeyboardPlatform {
    const platformOS = input.platformOS ?? Platform.OS;
    if (platformOS === 'ios') return 'ios';
    if (platformOS === 'android') return 'android';
    if (platformOS === 'macos' || platformOS === 'windows' || platformOS === 'linux') return platformOS;
    return isAppleKeyboardPlatform(input) ? 'macos' : 'windows';
}

export function shouldIgnoreComposerKeyboardEvent(event: ComposerKeyEvent): boolean {
    return event.isComposing === true || event.repeat === true;
}

/** Whether this is the key that sends the text, also where Enter starts a new line. */
export function isComposerSendShortcut(
    event: ComposerKeyEvent,
    input: ComposerShortcutSettings & Readonly<{
        hasSendableInput: boolean;
        sendActionDisabled: boolean;
        platformOS?: string;
        webPlatform?: string;
    }>,
): boolean {
    if (shouldIgnoreComposerKeyboardEvent(event)) return false;
    if (input.sendActionDisabled || !input.hasSendableInput) return false;

    const dispatcher = createKeyboardShortcutDispatcher({
        enabled: input.keyboardShortcutsV2Enabled,
        enabledWhenDisabledCommandIds: ['composer.sendImmediate'],
        platform: resolveComposerKeyboardPlatform({
            platformOS: event.platformOS ?? input.platformOS,
            webPlatform: event.webPlatform ?? input.webPlatform,
        }),
        surface: Platform.OS === 'web' ? 'web' : 'native',
        singleKeyShortcutsEnabled: input.keyboardSingleKeyShortcutsEnabled,
        disabledCommandIds: input.keyboardShortcutDisabledCommandIdsV1,
        overrides: input.keyboardShortcutOverridesV1,
        handlers: {
            'composer.sendImmediate': () => undefined,
        },
        getContext: () => ({
            isEditableTarget: true,
            isComposing: event.isComposing === true,
        }),
    });
    return dispatcher({
        key: event.key,
        code: event.code ?? '',
        altKey: event.altKey === true,
        ctrlKey: event.ctrlKey === true,
        metaKey: event.metaKey === true,
        shiftKey: event.shiftKey === true,
        repeat: event.repeat === true,
        isComposing: event.isComposing === true,
    });
}

export function resolveComposerEnterAction(
    event: ComposerKeyEvent,
    input: Readonly<{
        enterToSendEnabled: boolean;
        hasSendableInput: boolean;
        sendActionDisabled: boolean;
        platformOS?: string;
        webPlatform?: string;
    }>,
): ComposerEnterAction | null {
    if (event.key !== 'Enter') return null;
    if (shouldIgnoreComposerKeyboardEvent(event)) return null;
    if (event.shiftKey === true) return null;
    if (input.sendActionDisabled || !input.hasSendableInput) return null;

    const hasNonShiftModifier = event.altKey === true || event.ctrlKey === true || event.metaKey === true;
    if (input.enterToSendEnabled && !hasNonShiftModifier) {
        return 'send';
    }

    return null;
}
