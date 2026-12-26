import type { ThemeSkinId } from '../skins/themeSkinId';
import type { BuiltInThemeProfileDefinition, BuiltInThemeProfilePresetId, ThemeProfileColorOverrides, ThemeProfileMode, ThemeProfileV1 } from './themeProfileTypes';
import { createBuiltInProfile } from './builtInThemeProfileFactory';

export type CuratedThemePalette = Readonly<{
    canvas: string;
    base: string;
    inset: string;
    elevated: string;
    selected: string;
    pressed: string;
    pressedOverlay: string;
    sectionTint: string;
    ripple: string;
    borderDefault: string;
    borderSurface: string;
    borderStrong: string;
    borderModal: string;
    highlight: string;
    textPrimary: string;
    textSecondary: string;
    textTertiary: string;
    textLink: string;
    textDestructive: string;
    textPlaceholder: string;
    textDisabled: string;
    activeBackground: string;
    activeBorder: string;
    activeForeground: string;
    successForeground: string;
    successBackground: string;
    successBorder: string;
    warningForeground: string;
    warningBackground: string;
    warningBorder: string;
    dangerForeground: string;
    dangerBackground: string;
    dangerBorder: string;
    infoForeground: string;
    infoBackground: string;
    infoBorder: string;
    neutralBackground: string;
    neutralBorder: string;
    buttonBackground: string;
    buttonDisabled: string;
    inputBackground: string;
    switchActive: string;
    syntaxKeyword: string;
    syntaxString: string;
    syntaxComment: string;
    syntaxNumber: string;
    syntaxFunction: string;
    diffAddedForeground: string;
    diffRemovedForeground: string;
    diffHunkForeground: string;
    permissionPlan: string;
    permissionReadOnly: string;
    overlayScrimSoft: string;
    overlayScrim: string;
    overlayScrimStrong: string;
    overlayScrimWizard: string;
}>;

const createCuratedThemeOverrides = (palette: CuratedThemePalette): ThemeProfileColorOverrides => ({
    'background.canvas': palette.canvas,
    'surface.base': palette.base,
    'surface.inset': palette.inset,
    'surface.elevated': palette.elevated,
    'surface.selected': palette.selected,
    'surface.pressed': palette.pressed,
    'surface.pressedOverlay': palette.pressedOverlay,
    'surface.sectionTint': palette.sectionTint,
    'surface.ripple': palette.ripple,
    'border.default': palette.borderDefault,
    'border.surface': palette.borderSurface,
    'border.strong': palette.borderStrong,
    'border.modal': palette.borderModal,
    'effect.surfaceHighlight': 'transparent',
    'chrome.header.background': palette.base,
    'chrome.header.foreground': palette.textPrimary,
    'text.primary': palette.textPrimary,
    'text.secondary': palette.textSecondary,
    'text.tertiary': palette.textTertiary,
    'text.link': palette.textLink,
    'text.destructive': palette.textDestructive,
    'text.placeholder': palette.textPlaceholder,
    'text.disabled': palette.textDisabled,
    'state.active.background': palette.activeBackground,
    'state.active.border': palette.activeBorder,
    'state.active.foreground': palette.activeForeground,
    'state.success.foreground': palette.successForeground,
    'state.success.background': palette.successBackground,
    'state.success.border': palette.successBorder,
    'state.warning.foreground': palette.warningForeground,
    'state.warning.background': palette.warningBackground,
    'state.warning.border': palette.warningBorder,
    'state.danger.foreground': palette.dangerForeground,
    'state.danger.background': palette.dangerBackground,
    'state.danger.border': palette.dangerBorder,
    'state.info.foreground': palette.infoForeground,
    'state.info.background': palette.infoBackground,
    'state.info.border': palette.infoBorder,
    'state.neutral.foreground': palette.textSecondary,
    'state.neutral.background': palette.neutralBackground,
    'state.neutral.border': palette.neutralBorder,
    'control.button.primary.background': palette.buttonBackground,
    'control.button.primary.foreground': palette.textPrimary,
    'control.button.primary.disabled': palette.buttonDisabled,
    'control.button.secondary.background': 'transparent',
    'control.button.secondary.foreground': palette.textPrimary,
    'control.input.background': palette.inputBackground,
    'control.input.foreground': palette.textPrimary,
    'control.input.placeholder': palette.textPlaceholder,
    'control.switch.track.active': palette.switchActive,
    'control.switch.track.inactive': palette.pressed,
    'control.switch.thumb.active': palette.textPrimary,
    'control.switch.thumb.inactive': palette.textPrimary,
    'control.radio.active': palette.activeForeground,
    'control.radio.inactive': palette.textTertiary,
    'control.segmentedControl.trackBackground': palette.inset,
    'control.segmentedControl.activeBackground': palette.selected,
    'control.fab.background': palette.buttonBackground,
    'control.fab.backgroundPressed': palette.pressed,
    'control.fab.foreground': palette.textPrimary,
    'control.permissionButton.allow.background': palette.successBackground,
    'control.permissionButton.allow.foreground': palette.successForeground,
    'control.permissionButton.deny.background': palette.dangerBackground,
    'control.permissionButton.deny.foreground': palette.dangerForeground,
    'control.permissionButton.allowAll.background': palette.infoBackground,
    'control.permissionButton.allowAll.foreground': palette.infoForeground,
    'control.permissionButton.inactive.background': palette.inset,
    'control.permissionButton.inactive.border': palette.borderSurface,
    'control.permissionButton.inactive.foreground': palette.textSecondary,
    'control.permissionButton.selected.background': palette.selected,
    'control.permissionButton.selected.border': palette.borderStrong,
    'control.permissionButton.selected.foreground': palette.textPrimary,
    'message.user.background': palette.buttonBackground,
    'message.user.foreground': palette.textPrimary,
    'message.agent.foreground': palette.textPrimary,
    'message.event.foreground': palette.textSecondary,
    'syntax.keyword': palette.syntaxKeyword,
    'syntax.string': palette.syntaxString,
    'syntax.comment': palette.syntaxComment,
    'syntax.number': palette.syntaxNumber,
    'syntax.function': palette.syntaxFunction,
    'syntax.default': palette.textPrimary,
    'versionControl.added.foreground': palette.successForeground,
    'versionControl.removed.foreground': palette.dangerForeground,
    'versionControl.added.background': palette.successBackground,
    'versionControl.removed.background': palette.dangerBackground,
    'diff.added.background': palette.successBackground,
    'diff.added.foreground': palette.diffAddedForeground,
    'diff.removed.background': palette.dangerBackground,
    'diff.removed.foreground': palette.diffRemovedForeground,
    'diff.hunk.background': palette.infoBackground,
    'diff.hunk.foreground': palette.diffHunkForeground,
    'diff.context.foreground': palette.textSecondary,
    'diff.inlineAdded.background': palette.successBorder,
    'diff.inlineAdded.foreground': palette.diffAddedForeground,
    'diff.inlineRemoved.background': palette.dangerBorder,
    'diff.inlineRemoved.foreground': palette.diffRemovedForeground,
    'permission.default': palette.textSecondary,
    'permission.acceptEdits': palette.successForeground,
    'permission.bypass': palette.dangerForeground,
    'permission.plan': palette.permissionPlan,
    'permission.readOnly': palette.permissionReadOnly,
    'permission.safeYolo': palette.warningForeground,
    'permission.yolo': palette.dangerForeground,
    'overlay.scrimSoft': palette.overlayScrimSoft,
    'overlay.scrim': palette.overlayScrim,
    'overlay.scrimStrong': palette.overlayScrimStrong,
    'overlay.scrimWizard': palette.overlayScrimWizard,
    'overlay.foreground': palette.textPrimary,
    'overlay.secondaryForeground': palette.textSecondary,
});

const createCuratedBuiltInProfile = (
    presetId: BuiltInThemeProfilePresetId,
    name: string,
    preferredMode: ThemeProfileMode,
    overrides: ThemeProfileV1['overrides'],
    skin?: ThemeSkinId,
): BuiltInThemeProfileDefinition => ({
    presetId,
    translationKey: `settingsAppearance.themeProfiles.presets.${presetId}`,
    preferredMode,
    cloneable: true,
    editable: false,
    deletable: false,
    profile: { ...createBuiltInProfile(presetId, name, preferredMode, overrides), ...(skin ? { skin } : null) },
});

/** `ownRoles` holds the colors for which a theme departs from the palette's usual mapping, or that the palette has no entry for. */
export const createDarkProfile = (presetId: BuiltInThemeProfilePresetId, name: string, palette: CuratedThemePalette, ownRoles: ThemeProfileColorOverrides = {}, skin?: ThemeSkinId): BuiltInThemeProfileDefinition => (
    createCuratedBuiltInProfile(presetId, name, 'dark', { light: {}, dark: { ...createCuratedThemeOverrides(palette), ...ownRoles } }, skin)
);

export const createLightProfile = (presetId: BuiltInThemeProfilePresetId, name: string, palette: CuratedThemePalette, ownRoles: ThemeProfileColorOverrides = {}, skin?: ThemeSkinId): BuiltInThemeProfileDefinition => (
    createCuratedBuiltInProfile(presetId, name, 'light', { light: { ...createCuratedThemeOverrides(palette), ...ownRoles }, dark: {} }, skin)
);
