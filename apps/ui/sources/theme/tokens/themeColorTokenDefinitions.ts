import type { Theme } from '@/theme';

export type ThemeColorTokenGroup =
    | 'background'
    | 'surface'
    | 'border'
    | 'effect'
    | 'chrome'
    | 'text'
    | 'state'
    | 'control'
    | 'composer'
    | 'message'
    | 'syntax'
    | 'ansi'
    | 'versionControl'
    | 'diff'
    | 'permission'
    | 'overlay';

export type ThemeColorTokenContrastPair = Readonly<{
    tokenId: string;
    minRatio: number;
}>;

type EditableThemeColorTokenDefinitionInput = Readonly<{
    id: string;
    path: readonly string[];
    group: ThemeColorTokenGroup;
    valueKind: 'color';
    contrastPairs?: readonly ThemeColorTokenContrastPair[];
}>;

export type EditableThemeColorTokenDefinition = EditableThemeColorTokenDefinitionInput & Readonly<{
    id: ThemeColorTokenId;
}>;

export type ThemeColorTokenClassificationStatus = 'internal' | 'derived' | 'deprecated';

export type ThemeColorTokenClassification = Readonly<{
    path: readonly string[];
    status: ThemeColorTokenClassificationStatus;
    reason: string;
}>;

const textOnCanvasAndSurface = [
    { tokenId: 'background.canvas', minRatio: 4.5 },
    { tokenId: 'surface.base', minRatio: 4.5 },
] as const;

const stateContrast = (backgroundTokenId: string) => [{ tokenId: backgroundTokenId, minRatio: 4.5 }] as const;

/**
 * WCAG 2.2 SC 1.4.11 / 2.4.11: a focus indicator needs 3:1 against everything adjacent to it, not
 * the 4.5:1 that text needs. `surface.base` and `border.strong` are the two extremes the ring is
 * drawn over; `components/ui/interaction/focusRingContrast.test.ts` checks the full surface table.
 */
const focusIndicatorContrast = [
    { tokenId: 'surface.base', minRatio: 3 },
    { tokenId: 'border.strong', minRatio: 3 },
] as const;

const defineEditableThemeColorToken = <const TDefinition extends EditableThemeColorTokenDefinitionInput>(definition: TDefinition) => definition;

/**
 * The name and the description of a token are texts of the app: `settingsAppearance.themeProfiles.tokens.<id>`.
 *
 * `state.<variant>.onTint` is the ink for text rendered ON the matching state tint; the sibling
 * `foreground` stays the glyph/icon/border tint on ordinary surfaces. One rule decides which:
 * text on `state.X.background` uses `state.X.onTint`, everything else uses `state.X.foreground`.
 */
export const EDITABLE_THEME_COLOR_TOKEN_DEFINITIONS = [
    defineEditableThemeColorToken({ id: 'background.canvas', path: ['background', 'canvas'], group: 'background', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'surface.base', path: ['surface', 'base'], group: 'surface', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'surface.inset', path: ['surface', 'inset'], group: 'surface', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'surface.elevated', path: ['surface', 'elevated'], group: 'surface', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'surface.pressed', path: ['surface', 'pressed'], group: 'surface', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'surface.selected', path: ['surface', 'selected'], group: 'surface', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'surface.pressedOverlay', path: ['surface', 'pressedOverlay'], group: 'surface', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'surface.ripple', path: ['surface', 'ripple'], group: 'surface', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'surface.sectionTint', path: ['surface', 'sectionTint'], group: 'surface', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'border.default', path: ['border', 'default'], group: 'border', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'border.subtle', path: ['border', 'subtle'], group: 'border', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'border.surface', path: ['border', 'surface'], group: 'border', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'border.strong', path: ['border', 'strong'], group: 'border', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'border.modal', path: ['border', 'modal'], group: 'border', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'effect.surfaceHighlight', path: ['effect', 'surfaceHighlight'], group: 'effect', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'chrome.header.background', path: ['chrome', 'header', 'background'], group: 'chrome', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'chrome.header.foreground', path: ['chrome', 'header', 'foreground'], group: 'chrome', valueKind: 'color', contrastPairs: stateContrast('chrome.header.background') }),

    defineEditableThemeColorToken({ id: 'text.primary', path: ['text', 'primary'], group: 'text', valueKind: 'color', contrastPairs: textOnCanvasAndSurface }),
    defineEditableThemeColorToken({ id: 'text.secondary', path: ['text', 'secondary'], group: 'text', valueKind: 'color', contrastPairs: textOnCanvasAndSurface }),
    defineEditableThemeColorToken({ id: 'text.tertiary', path: ['text', 'tertiary'], group: 'text', valueKind: 'color', contrastPairs: textOnCanvasAndSurface }),
    defineEditableThemeColorToken({ id: 'text.link', path: ['text', 'link'], group: 'text', valueKind: 'color', contrastPairs: textOnCanvasAndSurface }),
    defineEditableThemeColorToken({ id: 'text.destructive', path: ['text', 'destructive'], group: 'text', valueKind: 'color', contrastPairs: textOnCanvasAndSurface }),
    defineEditableThemeColorToken({ id: 'text.placeholder', path: ['text', 'placeholder'], group: 'text', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'text.disabled', path: ['text', 'disabled'], group: 'text', valueKind: 'color' }),

    defineEditableThemeColorToken({ id: 'state.success.foreground', path: ['state', 'success', 'foreground'], group: 'state', valueKind: 'color', contrastPairs: stateContrast('state.success.background') }),
    defineEditableThemeColorToken({ id: 'state.success.onTint', path: ['state', 'success', 'onTint'], group: 'state', valueKind: 'color', contrastPairs: stateContrast('state.success.background') }),
    defineEditableThemeColorToken({ id: 'state.success.background', path: ['state', 'success', 'background'], group: 'state', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'state.success.border', path: ['state', 'success', 'border'], group: 'state', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'state.warning.foreground', path: ['state', 'warning', 'foreground'], group: 'state', valueKind: 'color', contrastPairs: stateContrast('state.warning.background') }),
    defineEditableThemeColorToken({ id: 'state.warning.onTint', path: ['state', 'warning', 'onTint'], group: 'state', valueKind: 'color', contrastPairs: stateContrast('state.warning.background') }),
    defineEditableThemeColorToken({ id: 'state.warning.background', path: ['state', 'warning', 'background'], group: 'state', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'state.warning.border', path: ['state', 'warning', 'border'], group: 'state', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'state.danger.foreground', path: ['state', 'danger', 'foreground'], group: 'state', valueKind: 'color', contrastPairs: stateContrast('state.danger.background') }),
    defineEditableThemeColorToken({ id: 'state.danger.onTint', path: ['state', 'danger', 'onTint'], group: 'state', valueKind: 'color', contrastPairs: stateContrast('state.danger.background') }),
    defineEditableThemeColorToken({ id: 'state.danger.background', path: ['state', 'danger', 'background'], group: 'state', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'state.danger.border', path: ['state', 'danger', 'border'], group: 'state', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'state.info.foreground', path: ['state', 'info', 'foreground'], group: 'state', valueKind: 'color', contrastPairs: stateContrast('state.info.background') }),
    defineEditableThemeColorToken({ id: 'state.info.onTint', path: ['state', 'info', 'onTint'], group: 'state', valueKind: 'color', contrastPairs: stateContrast('state.info.background') }),
    defineEditableThemeColorToken({ id: 'state.info.background', path: ['state', 'info', 'background'], group: 'state', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'state.info.border', path: ['state', 'info', 'border'], group: 'state', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'state.neutral.foreground', path: ['state', 'neutral', 'foreground'], group: 'state', valueKind: 'color', contrastPairs: stateContrast('state.neutral.background') }),
    defineEditableThemeColorToken({ id: 'state.neutral.onTint', path: ['state', 'neutral', 'onTint'], group: 'state', valueKind: 'color', contrastPairs: stateContrast('state.neutral.background') }),
    defineEditableThemeColorToken({ id: 'state.neutral.background', path: ['state', 'neutral', 'background'], group: 'state', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'state.neutral.border', path: ['state', 'neutral', 'border'], group: 'state', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'state.active.foreground', path: ['state', 'active', 'foreground'], group: 'state', valueKind: 'color', contrastPairs: stateContrast('state.active.background') }),
    defineEditableThemeColorToken({ id: 'state.active.onTint', path: ['state', 'active', 'onTint'], group: 'state', valueKind: 'color', contrastPairs: stateContrast('state.active.background') }),
    defineEditableThemeColorToken({ id: 'state.active.background', path: ['state', 'active', 'background'], group: 'state', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'state.active.border', path: ['state', 'active', 'border'], group: 'state', valueKind: 'color' }),

    defineEditableThemeColorToken({ id: 'control.button.primary.background', path: ['button', 'primary', 'background'], group: 'control', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'control.button.primary.foreground', path: ['button', 'primary', 'tint'], group: 'control', valueKind: 'color', contrastPairs: stateContrast('control.button.primary.background') }),
    defineEditableThemeColorToken({ id: 'control.button.primary.disabled', path: ['button', 'primary', 'disabled'], group: 'control', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'control.button.secondary.background', path: ['button', 'secondary', 'background'], group: 'control', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'control.button.secondary.foreground', path: ['button', 'secondary', 'tint'], group: 'control', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'control.input.background', path: ['input', 'background'], group: 'control', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'control.input.foreground', path: ['input', 'text'], group: 'control', valueKind: 'color', contrastPairs: stateContrast('control.input.background') }),
    defineEditableThemeColorToken({ id: 'control.input.placeholder', path: ['input', 'placeholder'], group: 'control', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'control.switch.track.active', path: ['switch', 'track', 'active'], group: 'control', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'control.switch.track.inactive', path: ['switch', 'track', 'inactive'], group: 'control', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'control.switch.thumb.active', path: ['switch', 'thumb', 'active'], group: 'control', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'control.switch.thumb.inactive', path: ['switch', 'thumb', 'inactive'], group: 'control', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'control.radio.active', path: ['radio', 'active'], group: 'control', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'control.radio.inactive', path: ['radio', 'inactive'], group: 'control', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'control.radio.dot', path: ['radio', 'dot'], group: 'control', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'control.segmentedControl.trackBackground', path: ['segmentedControl', 'trackBackground'], group: 'control', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'control.segmentedControl.activeBackground', path: ['segmentedControl', 'activeBackground'], group: 'control', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'control.fab.background', path: ['fab', 'background'], group: 'control', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'control.fab.backgroundPressed', path: ['fab', 'backgroundPressed'], group: 'control', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'control.fab.foreground', path: ['fab', 'icon'], group: 'control', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'control.permissionButton.allow.background', path: ['permissionButton', 'allow', 'background'], group: 'control', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'control.permissionButton.allow.foreground', path: ['permissionButton', 'allow', 'text'], group: 'control', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'control.permissionButton.deny.background', path: ['permissionButton', 'deny', 'background'], group: 'control', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'control.permissionButton.deny.foreground', path: ['permissionButton', 'deny', 'text'], group: 'control', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'control.permissionButton.allowAll.background', path: ['permissionButton', 'allowAll', 'background'], group: 'control', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'control.permissionButton.allowAll.foreground', path: ['permissionButton', 'allowAll', 'text'], group: 'control', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'control.permissionButton.inactive.background', path: ['permissionButton', 'inactive', 'background'], group: 'control', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'control.permissionButton.inactive.border', path: ['permissionButton', 'inactive', 'border'], group: 'control', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'control.permissionButton.inactive.foreground', path: ['permissionButton', 'inactive', 'text'], group: 'control', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'control.permissionButton.selected.background', path: ['permissionButton', 'selected', 'background'], group: 'control', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'control.permissionButton.selected.border', path: ['permissionButton', 'selected', 'border'], group: 'control', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'control.permissionButton.selected.foreground', path: ['permissionButton', 'selected', 'text'], group: 'control', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'focus.ring', path: ['focus', 'ring'], group: 'control', valueKind: 'color', contrastPairs: focusIndicatorContrast }),
    defineEditableThemeColorToken({ id: 'composer.chipTint', path: ['composer', 'chipTint'], group: 'composer', valueKind: 'color' }),

    defineEditableThemeColorToken({ id: 'message.user.background', path: ['message', 'user', 'background'], group: 'message', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'message.user.foreground', path: ['message', 'user', 'foreground'], group: 'message', valueKind: 'color', contrastPairs: stateContrast('message.user.background') }),
    defineEditableThemeColorToken({ id: 'message.agent.foreground', path: ['message', 'agent', 'foreground'], group: 'message', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'message.event.foreground', path: ['message', 'event', 'foreground'], group: 'message', valueKind: 'color' }),

    defineEditableThemeColorToken({ id: 'syntax.keyword', path: ['syntax', 'keyword'], group: 'syntax', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'syntax.string', path: ['syntax', 'string'], group: 'syntax', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'syntax.comment', path: ['syntax', 'comment'], group: 'syntax', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'syntax.number', path: ['syntax', 'number'], group: 'syntax', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'syntax.function', path: ['syntax', 'function'], group: 'syntax', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'syntax.default', path: ['syntax', 'default'], group: 'syntax', valueKind: 'color', contrastPairs: stateContrast('surface.inset') }),

    defineEditableThemeColorToken({ id: 'terminalScreen.background', path: ['terminalScreen', 'background'], group: 'ansi', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'terminalScreen.foreground', path: ['terminalScreen', 'foreground'], group: 'ansi', valueKind: 'color', contrastPairs: stateContrast('terminalScreen.background') }),
    defineEditableThemeColorToken({ id: 'terminalScreen.cursor', path: ['terminalScreen', 'cursor'], group: 'ansi', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'terminalScreen.selection', path: ['terminalScreen', 'selection'], group: 'ansi', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'ansi.black', path: ['ansi', 'black'], group: 'ansi', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'ansi.red', path: ['ansi', 'red'], group: 'ansi', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'ansi.green', path: ['ansi', 'green'], group: 'ansi', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'ansi.yellow', path: ['ansi', 'yellow'], group: 'ansi', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'ansi.blue', path: ['ansi', 'blue'], group: 'ansi', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'ansi.magenta', path: ['ansi', 'magenta'], group: 'ansi', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'ansi.cyan', path: ['ansi', 'cyan'], group: 'ansi', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'ansi.white', path: ['ansi', 'white'], group: 'ansi', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'ansi.brightBlack', path: ['ansi', 'brightBlack'], group: 'ansi', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'ansi.brightRed', path: ['ansi', 'brightRed'], group: 'ansi', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'ansi.brightGreen', path: ['ansi', 'brightGreen'], group: 'ansi', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'ansi.brightYellow', path: ['ansi', 'brightYellow'], group: 'ansi', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'ansi.brightBlue', path: ['ansi', 'brightBlue'], group: 'ansi', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'ansi.brightMagenta', path: ['ansi', 'brightMagenta'], group: 'ansi', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'ansi.brightCyan', path: ['ansi', 'brightCyan'], group: 'ansi', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'ansi.brightWhite', path: ['ansi', 'brightWhite'], group: 'ansi', valueKind: 'color' }),

    defineEditableThemeColorToken({ id: 'versionControl.added.foreground', path: ['versionControl', 'added', 'foreground'], group: 'versionControl', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'versionControl.removed.foreground', path: ['versionControl', 'removed', 'foreground'], group: 'versionControl', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'versionControl.added.background', path: ['versionControl', 'added', 'background'], group: 'versionControl', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'versionControl.removed.background', path: ['versionControl', 'removed', 'background'], group: 'versionControl', valueKind: 'color' }),

    defineEditableThemeColorToken({ id: 'diff.added.background', path: ['diff', 'added', 'background'], group: 'diff', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'diff.added.foreground', path: ['diff', 'added', 'foreground'], group: 'diff', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'diff.removed.background', path: ['diff', 'removed', 'background'], group: 'diff', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'diff.removed.foreground', path: ['diff', 'removed', 'foreground'], group: 'diff', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'diff.hunk.background', path: ['diff', 'hunk', 'background'], group: 'diff', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'diff.hunk.foreground', path: ['diff', 'hunk', 'foreground'], group: 'diff', valueKind: 'color', contrastPairs: stateContrast('diff.hunk.background') }),
    defineEditableThemeColorToken({ id: 'diff.context.foreground', path: ['diff', 'context', 'foreground'], group: 'diff', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'diff.inlineAdded.background', path: ['diff', 'inlineAdded', 'background'], group: 'diff', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'diff.inlineAdded.foreground', path: ['diff', 'inlineAdded', 'foreground'], group: 'diff', valueKind: 'color', contrastPairs: stateContrast('diff.inlineAdded.background') }),
    defineEditableThemeColorToken({ id: 'diff.inlineRemoved.background', path: ['diff', 'inlineRemoved', 'background'], group: 'diff', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'diff.inlineRemoved.foreground', path: ['diff', 'inlineRemoved', 'foreground'], group: 'diff', valueKind: 'color', contrastPairs: stateContrast('diff.inlineRemoved.background') }),

    defineEditableThemeColorToken({ id: 'permission.default', path: ['permission', 'default'], group: 'permission', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'permission.acceptEdits', path: ['permission', 'acceptEdits'], group: 'permission', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'permission.bypass', path: ['permission', 'bypass'], group: 'permission', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'permission.plan', path: ['permission', 'plan'], group: 'permission', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'permission.readOnly', path: ['permission', 'readOnly'], group: 'permission', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'permission.safeYolo', path: ['permission', 'safeYolo'], group: 'permission', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'permission.yolo', path: ['permission', 'yolo'], group: 'permission', valueKind: 'color' }),

    defineEditableThemeColorToken({ id: 'overlay.scrimSoft', path: ['overlay', 'scrimSoft'], group: 'overlay', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'overlay.scrim', path: ['overlay', 'scrim'], group: 'overlay', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'overlay.scrimStrong', path: ['overlay', 'scrimStrong'], group: 'overlay', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'overlay.scrimWizard', path: ['overlay', 'scrimWizard'], group: 'overlay', valueKind: 'color' }),
    defineEditableThemeColorToken({ id: 'overlay.foreground', path: ['overlay', 'foreground'], group: 'overlay', valueKind: 'color', contrastPairs: stateContrast('overlay.scrim') }),
    defineEditableThemeColorToken({ id: 'overlay.secondaryForeground', path: ['overlay', 'secondaryForeground'], group: 'overlay', valueKind: 'color' }),
] as const;

export type ThemeColorTokenId = typeof EDITABLE_THEME_COLOR_TOKEN_DEFINITIONS[number]['id'];

const accentPaletteTokenClassifications = [
    'blue',
    'green',
    'indigo',
    'orange',
    'purple',
    'red',
    'yellow',
].map((key) => ({
    path: ['accent', key],
    status: 'internal',
    reason: 'Decorative accent palette; public customization routes semantic uses through text, state, and control tokens.',
} as const));

const desktopPetOverlayTokenClassifications = [
    'background',
    'backgroundPressed',
    'controlBackground',
    'controlBackgroundPressed',
    'text',
    'textSecondary',
].map((key) => ({
    path: ['desktopPetOverlay', 'bubble', key],
    status: 'internal',
    reason: 'Feature-specific desktop pet bubble palette; not part of the V1 public theme profile surface.',
} as const));

const shadowLevelTokenClassifications = [1, 2, 3, 4, 5, 6].flatMap((level) => [
    {
        path: ['shadowLevels', String(level), 'boxShadow'],
        status: 'internal',
        reason: 'Shadow recipe string, not a standalone editable color token.',
    },
    {
        path: ['shadowLevels', String(level), 'shadowColor'],
        status: 'internal',
        reason: 'Native shadow recipe color, not a standalone editable color token.',
    },
] as const);

export const THEME_COLOR_TOKEN_CLASSIFICATIONS = [
    ...accentPaletteTokenClassifications,
    ...desktopPetOverlayTokenClassifications,
    ...shadowLevelTokenClassifications,

    { path: ['button', 'primary', 'gradient', 'colors', '0'], status: 'derived', reason: 'Primary button gradient stop derived from the primary button background recipe.' },
    { path: ['button', 'primary', 'gradient', 'colors', '1'], status: 'derived', reason: 'Primary button gradient stop derived from the primary button background recipe.' },
    { path: ['fab', 'gradient', 'colors', '0'], status: 'derived', reason: 'FAB gradient stop derived from the FAB background recipe.' },
    { path: ['fab', 'gradient', 'colors', '1'], status: 'derived', reason: 'FAB gradient stop derived from the FAB background recipe.' },
    { path: ['segmentedControl', 'activeGradient', 'colors', '0'], status: 'derived', reason: 'Segmented-control active gradient stop derived from active segment background.' },
    { path: ['segmentedControl', 'activeGradient', 'colors', '1'], status: 'derived', reason: 'Segmented-control active gradient stop derived from active segment background.' },

    { path: ['diff', 'added', 'border'], status: 'internal', reason: 'Diff added line border detail; V1 exposes added background and foreground only.' },
    { path: ['diff', 'removed', 'border'], status: 'internal', reason: 'Diff removed line border detail; V1 exposes removed background and foreground only.' },
    { path: ['diff', 'context', 'background'], status: 'internal', reason: 'Context-line background is currently an internal renderer detail; visible context foreground is public editable.' },
    { path: ['diff', 'error'], status: 'derived', reason: 'Diff error summary color follows state danger semantics.' },
    { path: ['diff', 'leadingSpaceDot'], status: 'internal', reason: 'Whitespace marker tint is an internal diff-rendering detail.' },
    { path: ['diff', 'lineNumber', 'background'], status: 'internal', reason: 'Diff gutter background is an internal renderer detail.' },
    { path: ['diff', 'lineNumber', 'foreground'], status: 'internal', reason: 'Diff gutter foreground is an internal renderer detail.' },
    { path: ['diff', 'outline'], status: 'internal', reason: 'Diff outline is an internal renderer detail rather than a V1 public token.' },
    { path: ['diff', 'success'], status: 'derived', reason: 'Diff success summary color follows state success semantics.' },

    { path: ['feed', 'card', 'background'], status: 'derived', reason: 'Tool feed card surface derived from surface.elevated so private transcript chrome follows active theme profiles.' },
    { path: ['shadow', 'color'], status: 'internal', reason: 'Legacy tint helper for computed shadows, not a standalone editable color token.' },
    { path: ['shadowPopoverArrowBoxShadow'], status: 'internal', reason: 'Popover arrow shadow recipe string, not a standalone editable color token.' },
    { path: ['glass', 'border'], status: 'internal', reason: 'Floating glass surface rim recipe (GlassPanel); V1 exposes shared border tokens rather than feature-specific chrome details.' },
    { path: ['glass', 'innerShadow'], status: 'internal', reason: 'Floating glass surface inner shadow recipe string (GlassPanel), not a standalone editable color token.' },
    { path: ['glass', 'composerInnerShadow'], status: 'internal', reason: 'Reduced-opacity inner shadow recipe for the opt-in glass composer surface only; internal chrome recipe rather than a standalone editable color token.' },
    { path: ['glass', 'castShadow'], status: 'internal', reason: 'Floating glass surface cast shadow recipe string (GlassPanel), not a standalone editable color token.' },
    { path: ['glass', 'composerSurface'], status: 'internal', reason: 'Solid fill for the opt-in glass composer surface; internal chrome recipe rather than a standalone editable color token.' },
    { path: ['glass', 'panelSurface'], status: 'internal', reason: 'Solid grey-ish fill for opt-in glass panels (e.g. the session-list selection action bar); internal chrome recipe rather than a standalone editable color token.' },
    { path: ['glass', 'webBlurTint'], status: 'internal', reason: 'Translucent glass tint: behind the web backdrop-filter blur (GlassSurface webBlur tier) and, unblurred, the Android tint tier; internal chrome recipe rather than a standalone editable color token.' },

    { path: ['status', 'actionRequired'], status: 'derived', reason: 'Connection status color derived from state warning semantics.' },
    { path: ['status', 'connected'], status: 'derived', reason: 'Connection status color derived from state success semantics.' },
    { path: ['status', 'connecting'], status: 'derived', reason: 'Connection status color derived from state info semantics.' },
    { path: ['status', 'default'], status: 'derived', reason: 'Connection status color derived from state neutral semantics.' },
    { path: ['status', 'disconnected'], status: 'derived', reason: 'Connection status color derived from state neutral semantics.' },
    { path: ['status', 'error'], status: 'derived', reason: 'Connection status color derived from state danger semantics.' },

    { path: ['syntax', 'bracket1'], status: 'internal', reason: 'Bracket-pair syntax color is internal until bracket colorization is exposed as a public editor token.' },
    { path: ['syntax', 'bracket2'], status: 'internal', reason: 'Bracket-pair syntax color is internal until bracket colorization is exposed as a public editor token.' },
    { path: ['syntax', 'bracket3'], status: 'internal', reason: 'Bracket-pair syntax color is internal until bracket colorization is exposed as a public editor token.' },
    { path: ['syntax', 'bracket4'], status: 'internal', reason: 'Bracket-pair syntax color is internal until bracket colorization is exposed as a public editor token.' },
    { path: ['syntax', 'bracket5'], status: 'internal', reason: 'Bracket-pair syntax color is internal until bracket colorization is exposed as a public editor token.' },
] as const satisfies readonly ThemeColorTokenClassification[];

const editableThemeColorTokenDefinitionsById = new Map<ThemeColorTokenId, EditableThemeColorTokenDefinition>(
    EDITABLE_THEME_COLOR_TOKEN_DEFINITIONS.map((definition) => [definition.id, definition]),
);

export function getEditableThemeColorTokenDefinition(tokenId: string): EditableThemeColorTokenDefinition | undefined {
    return editableThemeColorTokenDefinitionsById.get(tokenId as ThemeColorTokenId);
}

export function resolveThemeColorTokenBaseValue(theme: Theme, tokenId: string): string | undefined {
    const definition = getEditableThemeColorTokenDefinition(tokenId);
    if (!definition) return undefined;

    let value: unknown = theme.colors;
    for (const segment of definition.path) {
        if (value === null || typeof value !== 'object' || !(segment in value)) return undefined;
        value = (value as Record<string, unknown>)[segment];
    }

    return typeof value === 'string' ? value : undefined;
}
