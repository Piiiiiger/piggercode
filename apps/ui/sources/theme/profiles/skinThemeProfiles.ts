import { createDarkProfile, createLightProfile } from './curatedThemeProfileFactory';
import type { BuiltInThemeProfileDefinition, ThemeProfileColorOverrides } from './themeProfileTypes';

/** What programs write with on a dark screen. Shared: these themes keep the terminal dark in light mode too. */
const DARK_SCREEN_ANSI: ThemeProfileColorOverrides = {
    'ansi.black': '#45454F', 'ansi.red': '#EC6A5E', 'ansi.green': '#7CC592', 'ansi.yellow': '#DDB565', 'ansi.blue': '#8DB2F2', 'ansi.magenta': '#C6A3E6', 'ansi.cyan': '#7CC4CC', 'ansi.white': '#D0D0D6',
    'ansi.brightBlack': '#83838E', 'ansi.brightRed': '#F58A7F', 'ansi.brightGreen': '#98D8AB', 'ansi.brightYellow': '#EBCB86', 'ansi.brightBlue': '#A9C6F8', 'ansi.brightMagenta': '#D7BDF0', 'ansi.brightCyan': '#9AD6DC', 'ansi.brightWhite': '#F7F7F9',
};

/**
 * Terminal (终端): one ground under everything, lines for frames, the terminal's green as the accent. Its skin draws the
 * frames in the state colors: `text.link` needs the user, success is running, `text.tertiary` is idle, info is the
 * project tree and warning the open session.
 */
const TERMINAL_THEME_PROFILES: readonly BuiltInThemeProfileDefinition[] = [
    createDarkProfile('terminalDark', 'Terminal Dark', {
        canvas: '#0A0D0C', base: '#0A0D0C', inset: '#0A0D0C', elevated: '#101614', selected: '#1C2925', pressed: '#16201D',
        pressedOverlay: 'rgba(213,224,219,0.07)', sectionTint: 'transparent', ripple: 'rgba(213,224,219,0.11)', borderDefault: '#2F3B38', borderSurface: '#2F3B38', borderStrong: '#53635E', borderModal: '#53635E', highlight: 'transparent',
        textPrimary: '#D5E0DB', textSecondary: '#9FB0A9', textTertiary: '#84968F', textLink: '#FF8D9D', textDestructive: '#EC6A5E', textPlaceholder: '#7C8E87', textDisabled: '#5A6964',
        activeBackground: 'rgba(127,217,154,0.12)', activeBorder: 'rgba(127,217,154,0.42)', activeForeground: '#7FD99A', successForeground: '#7FD99A', successBackground: 'rgba(127,217,154,0.12)', successBorder: 'rgba(127,217,154,0.32)', warningForeground: '#E7C573', warningBackground: 'rgba(231,197,115,0.12)', warningBorder: 'rgba(231,197,115,0.32)', dangerForeground: '#EC6A5E', dangerBackground: 'rgba(236,106,94,0.14)', dangerBorder: 'rgba(236,106,94,0.34)', infoForeground: '#7FB2F0', infoBackground: 'rgba(127,178,240,0.12)', infoBorder: 'rgba(127,178,240,0.30)', neutralBackground: 'rgba(159,176,169,0.10)', neutralBorder: 'rgba(159,176,169,0.24)',
        buttonBackground: '#16201D', buttonDisabled: '#2F3B38', inputBackground: '#0A0D0C', switchActive: '#7FD99A', syntaxKeyword: '#C6A3E6', syntaxString: '#7FD99A', syntaxComment: '#7C8E87', syntaxNumber: '#E7C573', syntaxFunction: '#7FB2F0', diffAddedForeground: '#BFE6CB', diffRemovedForeground: '#F7C3BD', diffHunkForeground: '#9FB0A9', permissionPlan: '#7CC4CC', permissionReadOnly: '#7FB2F0', overlayScrimSoft: 'rgba(4,6,5,0.60)', overlayScrim: 'rgba(4,6,5,0.76)', overlayScrimStrong: 'rgba(4,6,5,0.88)', overlayScrimWizard: 'rgba(4,6,5,0.80)',
    }, {
        'border.subtle': '#1F2826', 'composer.chipTint': '#9FB0A9',
        'state.active.onTint': '#7FD99A', 'state.success.onTint': '#7FD99A', 'state.warning.onTint': '#E7C573', 'state.danger.onTint': '#F58A7F', 'state.info.onTint': '#9CC4F5', 'state.neutral.onTint': '#AEBDB7',
        'control.button.primary.background': '#7FD99A', 'control.button.primary.foreground': '#07130C',
        'control.fab.background': '#7FD99A', 'control.fab.backgroundPressed': '#5FC47E', 'control.fab.foreground': '#07130C',
        'control.switch.thumb.active': '#07130C', 'control.switch.thumb.inactive': '#9FB0A9', 'control.radio.active': '#7FD99A',
        ...DARK_SCREEN_ANSI,
        'terminalScreen.background': '#0A0D0C', 'terminalScreen.foreground': '#E6ECE9', 'terminalScreen.cursor': '#7FD99A', 'terminalScreen.selection': '#28493A',
    }, 'terminal'),
    createLightProfile('terminalLight', 'Terminal Light', {
        canvas: '#F3F1E7', base: '#F3F1E7', inset: '#F3F1E7', elevated: '#FAF8F0', selected: '#DCD8C6', pressed: '#E6E3D4',
        pressedOverlay: 'rgba(35,40,31,0.06)', sectionTint: 'transparent', ripple: 'rgba(35,40,31,0.09)', borderDefault: '#B9B6A3', borderSurface: '#B9B6A3', borderStrong: '#B2AF9C', borderModal: '#B2AF9C', highlight: 'transparent',
        textPrimary: '#23281F', textSecondary: '#4C5245', textTertiary: '#565B46', textLink: '#B0203F', textDestructive: '#A8321F', textPlaceholder: '#666A54', textDisabled: '#9A9B86',
        activeBackground: 'rgba(27,107,55,0.10)', activeBorder: 'rgba(27,107,55,0.40)', activeForeground: '#1B6B37', successForeground: '#1B6B37', successBackground: 'rgba(27,107,55,0.10)', successBorder: 'rgba(27,107,55,0.28)', warningForeground: '#7A580C', warningBackground: 'rgba(122,88,12,0.11)', warningBorder: 'rgba(122,88,12,0.28)', dangerForeground: '#A8321F', dangerBackground: 'rgba(168,50,31,0.10)', dangerBorder: 'rgba(168,50,31,0.28)', infoForeground: '#25559D', infoBackground: 'rgba(37,85,157,0.10)', infoBorder: 'rgba(37,85,157,0.28)', neutralBackground: 'rgba(76,82,69,0.08)', neutralBorder: 'rgba(76,82,69,0.24)',
        buttonBackground: '#E6E3D4', buttonDisabled: '#B9B6A3', inputBackground: '#FAF8F0', switchActive: '#23281F', syntaxKeyword: '#7A45A8', syntaxString: '#1B6B37', syntaxComment: '#666A54', syntaxNumber: '#7A580C', syntaxFunction: '#25559D', diffAddedForeground: '#154F29', diffRemovedForeground: '#8A2617', diffHunkForeground: '#4C5245', permissionPlan: '#12656F', permissionReadOnly: '#25559D', overlayScrimSoft: 'rgba(20,24,22,0.22)', overlayScrim: 'rgba(20,24,22,0.46)', overlayScrimStrong: 'rgba(20,24,22,0.58)', overlayScrimWizard: 'rgba(20,24,22,0.44)',
    }, {
        'border.subtle': '#D5D2C1', 'composer.chipTint': '#4C5245',
        'state.active.onTint': '#154F29', 'state.success.onTint': '#154F29', 'state.warning.onTint': '#5E4408', 'state.danger.onTint': '#8A2617', 'state.info.onTint': '#1E4680', 'state.neutral.onTint': '#41463B',
        'control.button.primary.background': '#23281F', 'control.button.primary.foreground': '#F3F1E7',
        'control.fab.background': '#23281F', 'control.fab.backgroundPressed': '#454C3E', 'control.fab.foreground': '#F3F1E7',
        'control.switch.thumb.active': '#F3F1E7', 'control.switch.thumb.inactive': '#4C5245', 'control.radio.active': '#23281F',
        'overlay.foreground': '#FFFFFF', 'overlay.secondaryForeground': 'rgba(255,255,255,0.90)',
        ...DARK_SCREEN_ANSI,
        'terminalScreen.background': '#141816', 'terminalScreen.foreground': '#E6ECE9', 'terminalScreen.cursor': '#7FD99A', 'terminalScreen.selection': '#2D4C3E',
    }, 'terminal'),
];

/**
 * Floating (悬浮): these are the colors of the page and of the words. The coloured room around it, with the glass the
 * sidebar is made of, is the skin's.
 */
const FLOATING_THEME_PROFILES: readonly BuiltInThemeProfileDefinition[] = [
    createDarkProfile('floatingDark', 'Floating Dark', {
        canvas: '#1A1116', base: '#231A1F', inset: '#1A1116', elevated: '#2D2228', selected: '#42323A', pressed: '#33272D',
        pressedOverlay: 'rgba(255,240,243,0.07)', sectionTint: 'transparent', ripple: 'rgba(255,240,243,0.11)', borderDefault: 'rgba(255,255,255,0.10)', borderSurface: 'rgba(255,255,255,0.12)', borderStrong: 'rgba(255,255,255,0.28)', borderModal: 'rgba(255,255,255,0.18)', highlight: 'rgba(255,255,255,0.05)',
        textPrimary: '#FBF1F2', textSecondary: '#D9C5CA', textTertiary: '#BBA5AC', textLink: '#FFA3B5', textDestructive: '#FF938A', textPlaceholder: '#A08A91', textDisabled: '#75626A',
        activeBackground: 'rgba(255,177,191,0.14)', activeBorder: 'rgba(255,177,191,0.44)', activeForeground: '#FFB1BF', successForeground: '#8FD6A4', successBackground: 'rgba(143,214,164,0.13)', successBorder: 'rgba(143,214,164,0.32)', warningForeground: '#F0C27B', warningBackground: 'rgba(240,194,123,0.13)', warningBorder: 'rgba(240,194,123,0.32)', dangerForeground: '#FF938A', dangerBackground: 'rgba(255,147,138,0.14)', dangerBorder: 'rgba(255,147,138,0.34)', infoForeground: '#B0C3FF', infoBackground: 'rgba(176,195,255,0.13)', infoBorder: 'rgba(176,195,255,0.30)', neutralBackground: 'rgba(217,197,202,0.10)', neutralBorder: 'rgba(217,197,202,0.24)',
        buttonBackground: '#33272D', buttonDisabled: '#42323A', inputBackground: '#1A1116', switchActive: '#FFB1BF', syntaxKeyword: '#D9B0EE', syntaxString: '#8FD6A4', syntaxComment: '#A08A91', syntaxNumber: '#F0C27B', syntaxFunction: '#B0C3FF', diffAddedForeground: '#C6EBD1', diffRemovedForeground: '#FFCDC8', diffHunkForeground: '#D9C5CA', permissionPlan: '#8CCFD4', permissionReadOnly: '#B0C3FF', overlayScrimSoft: 'rgba(14,8,11,0.56)', overlayScrim: 'rgba(14,8,11,0.72)', overlayScrimStrong: 'rgba(14,8,11,0.86)', overlayScrimWizard: 'rgba(14,8,11,0.78)',
    }, {
        'border.subtle': 'rgba(255,255,255,0.06)', 'composer.chipTint': '#D9C5CA',
        'state.active.onTint': '#FFC3CE', 'state.success.onTint': '#A6E0B8', 'state.warning.onTint': '#F4D09A', 'state.danger.onTint': '#FFAFA8', 'state.info.onTint': '#C4D2FF', 'state.neutral.onTint': '#DECCD1',
        'control.button.primary.background': '#FFB1BF', 'control.button.primary.foreground': '#4A0F1F',
        'control.fab.background': '#FFB1BF', 'control.fab.backgroundPressed': '#F393A5', 'control.fab.foreground': '#4A0F1F',
        'control.switch.thumb.active': '#4A0F1F', 'control.switch.thumb.inactive': '#D9C5CA', 'control.radio.active': '#FFB1BF',
        ...DARK_SCREEN_ANSI,
        'terminalScreen.background': '#1A1116', 'terminalScreen.foreground': '#F6F1F3', 'terminalScreen.cursor': '#FFB1BF', 'terminalScreen.selection': '#553642',
    }, 'floating'),
    createLightProfile('floatingLight', 'Floating Light', {
        canvas: '#FBF2EF', base: '#FFFFFF', inset: '#F8EBE8', elevated: '#FFFFFF', selected: '#F6DEDB', pressed: '#FAEAE7',
        pressedOverlay: 'rgba(51,25,31,0.05)', sectionTint: 'transparent', ripple: 'rgba(51,25,31,0.08)', borderDefault: 'rgba(120,50,60,0.14)', borderSurface: 'rgba(120,50,60,0.12)', borderStrong: 'rgba(120,50,60,0.36)', borderModal: 'rgba(120,50,60,0.18)', highlight: 'transparent',
        textPrimary: '#33191F', textSecondary: '#6D4A52', textTertiary: '#7A5760', textLink: '#A8223F', textDestructive: '#B3261E', textPlaceholder: '#8A6870', textDisabled: '#B79FA5',
        activeBackground: 'rgba(168,34,63,0.09)', activeBorder: 'rgba(168,34,63,0.38)', activeForeground: '#A8223F', successForeground: '#1F6B3B', successBackground: 'rgba(31,107,59,0.10)', successBorder: 'rgba(31,107,59,0.28)', warningForeground: '#7D5308', warningBackground: 'rgba(125,83,8,0.11)', warningBorder: 'rgba(125,83,8,0.28)', dangerForeground: '#B3261E', dangerBackground: 'rgba(179,38,30,0.09)', dangerBorder: 'rgba(179,38,30,0.28)', infoForeground: '#3552A8', infoBackground: 'rgba(53,82,168,0.09)', infoBorder: 'rgba(53,82,168,0.28)', neutralBackground: 'rgba(109,74,82,0.08)', neutralBorder: 'rgba(109,74,82,0.22)',
        buttonBackground: '#FAEAE7', buttonDisabled: '#F1D8D6', inputBackground: '#FFFFFF', switchActive: '#A8223F', syntaxKeyword: '#7A3E9D', syntaxString: '#1F6B3B', syntaxComment: '#8A6870', syntaxNumber: '#7D5308', syntaxFunction: '#3552A8', diffAddedForeground: '#164F2B', diffRemovedForeground: '#8F1D17', diffHunkForeground: '#6D4A52', permissionPlan: '#146570', permissionReadOnly: '#3552A8', overlayScrimSoft: 'rgba(51,25,31,0.20)', overlayScrim: 'rgba(51,25,31,0.42)', overlayScrimStrong: 'rgba(51,25,31,0.56)', overlayScrimWizard: 'rgba(51,25,31,0.42)',
    }, {
        'border.subtle': 'rgba(120,50,60,0.08)', 'composer.chipTint': '#6D4A52',
        'state.active.onTint': '#8E1B34', 'state.success.onTint': '#17532E', 'state.warning.onTint': '#5F3F06', 'state.danger.onTint': '#8F1D17', 'state.info.onTint': '#2A4288', 'state.neutral.onTint': '#573A41',
        'control.button.primary.background': '#FF9DB0', 'control.button.primary.foreground': '#4A0F1F',
        'control.fab.background': '#FF9DB0', 'control.fab.backgroundPressed': '#F4839A', 'control.fab.foreground': '#4A0F1F',
        'control.switch.thumb.active': '#FFFFFF', 'control.switch.thumb.inactive': '#6D4A52', 'control.radio.active': '#A8223F',
        'overlay.foreground': '#FFFFFF', 'overlay.secondaryForeground': 'rgba(255,255,255,0.90)',
        ...DARK_SCREEN_ANSI,
        'terminalScreen.background': '#1A1116', 'terminalScreen.foreground': '#F6F1F3', 'terminalScreen.cursor': '#FFB1BF', 'terminalScreen.selection': '#553642',
    }, 'floating'),
];

/**
 * Paper & Ink (纸墨): one sheet under everything and the ink on it, with the red of a seal for what waits. In light mode
 * the terminal stays dark, as a plate set into the page.
 */
const PRINT_THEME_PROFILES: readonly BuiltInThemeProfileDefinition[] = [
    createDarkProfile('printDark', 'Paper & Ink Dark', {
        canvas: '#28221B', base: '#28221B', inset: '#211C16', elevated: '#312A21', selected: '#3F3529', pressed: '#342C23',
        pressedOverlay: 'rgba(240,228,203,0.07)', sectionTint: 'transparent', ripple: 'rgba(240,228,203,0.11)', borderDefault: '#5B4F3F', borderSurface: '#5B4F3F', borderStrong: '#D9C9A8', borderModal: '#8A7A62', highlight: 'transparent',
        textPrimary: '#F0E4CB', textSecondary: '#CDBD9F', textTertiary: '#B3A48A', textLink: '#F5876F', textDestructive: '#FF9380', textPlaceholder: '#A3937A', textDisabled: '#75684F',
        activeBackground: 'rgba(245,135,111,0.14)', activeBorder: 'rgba(245,135,111,0.46)', activeForeground: '#F5876F', successForeground: '#A3C585', successBackground: 'rgba(163,197,133,0.13)', successBorder: 'rgba(163,197,133,0.34)', warningForeground: '#E3B667', warningBackground: 'rgba(227,182,103,0.13)', warningBorder: 'rgba(227,182,103,0.34)', dangerForeground: '#FF9380', dangerBackground: 'rgba(255,147,128,0.14)', dangerBorder: 'rgba(255,147,128,0.34)', infoForeground: '#9DBBD6', infoBackground: 'rgba(157,187,214,0.13)', infoBorder: 'rgba(157,187,214,0.34)', neutralBackground: 'rgba(205,189,159,0.11)', neutralBorder: 'rgba(205,189,159,0.28)',
        buttonBackground: '#352D24', buttonDisabled: '#443A2D', inputBackground: '#211C16', switchActive: '#BD3F28', syntaxKeyword: '#D3A6C9', syntaxString: '#A3C585', syntaxComment: '#A3937A', syntaxNumber: '#E3B667', syntaxFunction: '#9DBBD6', diffAddedForeground: '#D3E6C2', diffRemovedForeground: '#FFD0C6', diffHunkForeground: '#CDBD9F', permissionPlan: '#8FC2BC', permissionReadOnly: '#9DBBD6', overlayScrimSoft: 'rgba(12,9,6,0.56)', overlayScrim: 'rgba(12,9,6,0.72)', overlayScrimStrong: 'rgba(12,9,6,0.84)', overlayScrimWizard: 'rgba(12,9,6,0.76)',
    }, {
        'border.subtle': '#40372C', 'composer.chipTint': '#CDBD9F',
        'state.active.onTint': '#FFA694', 'state.success.onTint': '#BBD8A2', 'state.warning.onTint': '#EDC988', 'state.danger.onTint': '#FFAFA0', 'state.info.onTint': '#B7CFE5', 'state.neutral.onTint': '#D8CAB0',
        'control.button.primary.background': '#BD3F28', 'control.button.primary.foreground': '#FFF6E8',
        'control.fab.background': '#BD3F28', 'control.fab.backgroundPressed': '#A53520', 'control.fab.foreground': '#FFF6E8',
        'control.switch.thumb.active': '#FFF6E8', 'control.switch.thumb.inactive': '#CDBD9F', 'control.radio.active': '#F5876F',
        ...DARK_SCREEN_ANSI,
        'terminalScreen.background': '#17130F', 'terminalScreen.foreground': '#EFE7D8', 'terminalScreen.cursor': '#F5876F', 'terminalScreen.selection': '#4F4433',
    }, 'print'),
    createLightProfile('printLight', 'Paper & Ink Light', {
        canvas: '#F3ECDB', base: '#F3ECDB', inset: '#EAE1CB', elevated: '#FBF7EC', selected: '#E4D8BD', pressed: '#EBE2CC',
        pressedOverlay: 'rgba(42,35,26,0.06)', sectionTint: 'transparent', ripple: 'rgba(42,35,26,0.09)', borderDefault: '#C9BB9D', borderSurface: '#C9BB9D', borderStrong: '#2A231A', borderModal: '#8A7B5F', highlight: 'transparent',
        textPrimary: '#2A231A', textSecondary: '#5D5140', textTertiary: '#695B45', textLink: '#A92C18', textDestructive: '#A32517', textPlaceholder: '#75664D', textDisabled: '#A99B80',
        activeBackground: 'rgba(169,44,24,0.09)', activeBorder: 'rgba(169,44,24,0.40)', activeForeground: '#A92C18', successForeground: '#3F6122', successBackground: 'rgba(63,97,34,0.11)', successBorder: 'rgba(63,97,34,0.32)', warningForeground: '#765008', warningBackground: 'rgba(118,80,8,0.12)', warningBorder: 'rgba(118,80,8,0.32)', dangerForeground: '#A32517', dangerBackground: 'rgba(163,37,23,0.10)', dangerBorder: 'rgba(163,37,23,0.32)', infoForeground: '#2F5478', infoBackground: 'rgba(47,84,120,0.10)', infoBorder: 'rgba(47,84,120,0.32)', neutralBackground: 'rgba(93,81,64,0.10)', neutralBorder: 'rgba(93,81,64,0.28)',
        buttonBackground: '#EBE2CC', buttonDisabled: '#DDD1B5', inputBackground: '#FBF7EC', switchActive: '#A92C18', syntaxKeyword: '#7C3A78', syntaxString: '#3F6122', syntaxComment: '#75664D', syntaxNumber: '#765008', syntaxFunction: '#2F5478', diffAddedForeground: '#2E4A17', diffRemovedForeground: '#821D11', diffHunkForeground: '#5D5140', permissionPlan: '#1F5F5A', permissionReadOnly: '#2F5478', overlayScrimSoft: 'rgba(42,35,26,0.24)', overlayScrim: 'rgba(42,35,26,0.46)', overlayScrimStrong: 'rgba(42,35,26,0.60)', overlayScrimWizard: 'rgba(42,35,26,0.44)',
    }, {
        'border.subtle': '#DCD1B8', 'composer.chipTint': '#5D5140',
        'state.active.onTint': '#8A2110', 'state.success.onTint': '#2E4A17', 'state.warning.onTint': '#5A3C05', 'state.danger.onTint': '#821D11', 'state.info.onTint': '#23415E', 'state.neutral.onTint': '#4B4133',
        'control.button.primary.background': '#B3301B', 'control.button.primary.foreground': '#FFF6E8',
        'control.fab.background': '#B3301B', 'control.fab.backgroundPressed': '#962514', 'control.fab.foreground': '#FFF6E8',
        'control.switch.thumb.active': '#FFF6E8', 'control.switch.thumb.inactive': '#5D5140', 'control.radio.active': '#A92C18',
        'overlay.foreground': '#FFFFFF', 'overlay.secondaryForeground': 'rgba(255,255,255,0.90)',
        ...DARK_SCREEN_ANSI,
        'terminalScreen.background': '#201C17', 'terminalScreen.foreground': '#EFE7D8', 'terminalScreen.cursor': '#F5876F', 'terminalScreen.selection': '#4F4433',
    }, 'print'),
];

/**
 * Pixel (像素): the violet night of an old game, its frames in the color of the words and pink on its buttons. The tags
 * of the list and the yellow of the open session are the skin's.
 */
const PIXEL_THEME_PROFILES: readonly BuiltInThemeProfileDefinition[] = [
    createDarkProfile('pixelDark', 'Pixel Dark', {
        canvas: '#1D1B36', base: '#2A2750', inset: '#201D40', elevated: '#322E5C', selected: '#3F3A70', pressed: '#363262',
        pressedOverlay: 'rgba(243,239,255,0.08)', sectionTint: 'transparent', ripple: 'rgba(243,239,255,0.12)', borderDefault: 'rgba(243,239,255,0.26)', borderSurface: '#F3EFFF', borderStrong: '#F3EFFF', borderModal: '#F3EFFF', highlight: 'transparent',
        textPrimary: '#F3EFFF', textSecondary: '#C3BCE6', textTertiary: '#B0A8D8', textLink: '#FF8FB4', textDestructive: '#FF9A93', textPlaceholder: '#9D95C9', textDisabled: '#7570A0',
        activeBackground: 'rgba(255,230,107,0.16)', activeBorder: '#FFE66B', activeForeground: '#FFE66B', successForeground: '#5BE08A', successBackground: 'rgba(91,224,138,0.14)', successBorder: 'rgba(91,224,138,0.50)', warningForeground: '#FFD75E', warningBackground: 'rgba(255,215,94,0.14)', warningBorder: 'rgba(255,215,94,0.50)', dangerForeground: '#FF9A93', dangerBackground: 'rgba(255,154,147,0.16)', dangerBorder: 'rgba(255,154,147,0.50)', infoForeground: '#7FCBFF', infoBackground: 'rgba(127,203,255,0.14)', infoBorder: 'rgba(127,203,255,0.50)', neutralBackground: 'rgba(195,188,230,0.12)', neutralBorder: 'rgba(195,188,230,0.40)',
        buttonBackground: '#3F3A70', buttonDisabled: '#4A4580', inputBackground: '#201D40', switchActive: '#5BE08A', syntaxKeyword: '#D0BBFF', syntaxString: '#5BE08A', syntaxComment: '#A39BCE', syntaxNumber: '#FFE66B', syntaxFunction: '#7FCBFF', diffAddedForeground: '#C4F5D5', diffRemovedForeground: '#FFD0CC', diffHunkForeground: '#C3BCE6', permissionPlan: '#6FDDE0', permissionReadOnly: '#7FCBFF', overlayScrimSoft: 'rgba(10,9,20,0.60)', overlayScrim: 'rgba(10,9,20,0.76)', overlayScrimStrong: 'rgba(10,9,20,0.88)', overlayScrimWizard: 'rgba(10,9,20,0.80)',
    }, {
        'border.subtle': 'rgba(243,239,255,0.14)', 'composer.chipTint': '#C3BCE6',
        'state.active.onTint': '#FFEE9C', 'state.success.onTint': '#8CEBAE', 'state.warning.onTint': '#FFE28A', 'state.danger.onTint': '#FFB5B0', 'state.info.onTint': '#A6DBFF', 'state.neutral.onTint': '#D0CAEE',
        'control.button.primary.background': '#FF77A8', 'control.button.primary.foreground': '#1A1830',
        'control.fab.background': '#FF77A8', 'control.fab.backgroundPressed': '#F05C92', 'control.fab.foreground': '#1A1830',
        'control.switch.thumb.active': '#1A1830', 'control.switch.thumb.inactive': '#C3BCE6', 'control.radio.active': '#FF77A8',
        ...DARK_SCREEN_ANSI,
        'terminalScreen.background': '#12101F', 'terminalScreen.foreground': '#F3EFFF', 'terminalScreen.cursor': '#FFE66B', 'terminalScreen.selection': '#453F78',
    }, 'pixel'),
    createLightProfile('pixelLight', 'Pixel Light', {
        canvas: '#CFCFDB', base: '#FFFFFF', inset: '#EDEDF3', elevated: '#FFFFFF', selected: '#D5D5E4', pressed: '#E8E8F0',
        pressedOverlay: 'rgba(17,17,17,0.06)', sectionTint: 'transparent', ripple: 'rgba(17,17,17,0.10)', borderDefault: 'rgba(17,17,17,0.26)', borderSurface: '#111111', borderStrong: '#111111', borderModal: '#111111', highlight: 'transparent',
        textPrimary: '#111111', textSecondary: '#333340', textTertiary: '#44444F', textLink: '#A8123F', textDestructive: '#A3231A', textPlaceholder: '#5A5A68', textDisabled: '#8E8E9C',
        activeBackground: '#D5D5E4', activeBorder: '#111111', activeForeground: '#111111', successForeground: '#0F5F2C', successBackground: 'rgba(15,95,44,0.12)', successBorder: 'rgba(15,95,44,0.50)', warningForeground: '#6B4700', warningBackground: 'rgba(107,71,0,0.13)', warningBorder: 'rgba(107,71,0,0.50)', dangerForeground: '#A3231A', dangerBackground: 'rgba(163,35,26,0.11)', dangerBorder: 'rgba(163,35,26,0.50)', infoForeground: '#0E4E8F', infoBackground: 'rgba(14,78,143,0.11)', infoBorder: 'rgba(14,78,143,0.50)', neutralBackground: 'rgba(17,17,17,0.08)', neutralBorder: 'rgba(17,17,17,0.40)',
        buttonBackground: '#E8E8F0', buttonDisabled: '#C9C9D6', inputBackground: '#FFFFFF', switchActive: '#13783A', syntaxKeyword: '#5F2FA8', syntaxString: '#0F5F2C', syntaxComment: '#5A5A68', syntaxNumber: '#6B4700', syntaxFunction: '#0E4E8F', diffAddedForeground: '#0A4522', diffRemovedForeground: '#841A12', diffHunkForeground: '#333340', permissionPlan: '#0B565E', permissionReadOnly: '#0E4E8F', overlayScrimSoft: 'rgba(17,17,17,0.26)', overlayScrim: 'rgba(17,17,17,0.50)', overlayScrimStrong: 'rgba(17,17,17,0.62)', overlayScrimWizard: 'rgba(17,17,17,0.48)',
    }, {
        'border.subtle': 'rgba(17,17,17,0.14)', 'composer.chipTint': '#333340',
        'state.active.onTint': '#111111', 'state.success.onTint': '#0A4522', 'state.warning.onTint': '#4F3500', 'state.danger.onTint': '#841A12', 'state.info.onTint': '#0A3D72', 'state.neutral.onTint': '#2A2A35',
        'control.button.primary.background': '#FF77A8', 'control.button.primary.foreground': '#1A1830',
        'control.fab.background': '#FF77A8', 'control.fab.backgroundPressed': '#F05C92', 'control.fab.foreground': '#1A1830',
        'control.switch.thumb.active': '#FFFFFF', 'control.switch.thumb.inactive': '#333340', 'control.radio.active': '#D11F55',
        'overlay.foreground': '#FFFFFF', 'overlay.secondaryForeground': 'rgba(255,255,255,0.90)',
        ...DARK_SCREEN_ANSI,
        'terminalScreen.background': '#12101F', 'terminalScreen.foreground': '#F3EFFF', 'terminalScreen.cursor': '#FFE66B', 'terminalScreen.selection': '#453F78',
    }, 'pixel'),
];

/**
 * Bold Lines (粗线): black, one yellow and lines in the color of the words. The blocks behind the titles of the list and
 * the shadows are the skin's.
 */
const BOLD_THEME_PROFILES: readonly BuiltInThemeProfileDefinition[] = [
    createDarkProfile('boldDark', 'Bold Lines Dark', {
        canvas: '#121016', base: '#1B1822', inset: '#121016', elevated: '#25212E', selected: '#3A3446', pressed: '#2C2736',
        pressedOverlay: 'rgba(255,241,207,0.08)', sectionTint: 'transparent', ripple: 'rgba(255,241,207,0.12)', borderDefault: 'rgba(255,241,207,0.30)', borderSurface: '#FFF1CF', borderStrong: '#FFF1CF', borderModal: '#FFF1CF', highlight: 'transparent',
        textPrimary: '#FFF1CF', textSecondary: '#CBBF9F', textTertiary: '#B8AD8E', textLink: '#FF82A6', textDestructive: '#FF8468', textPlaceholder: '#A39A80', textDisabled: '#6E6857',
        activeBackground: 'rgba(255,212,59,0.16)', activeBorder: '#FFD43B', activeForeground: '#FFD43B', successForeground: '#4FE07F', successBackground: 'rgba(79,224,127,0.14)', successBorder: 'rgba(79,224,127,0.50)', warningForeground: '#FFD43B', warningBackground: 'rgba(255,212,59,0.14)', warningBorder: 'rgba(255,212,59,0.50)', dangerForeground: '#FF8468', dangerBackground: 'rgba(255,132,104,0.16)', dangerBorder: 'rgba(255,132,104,0.50)', infoForeground: '#6CC2FF', infoBackground: 'rgba(108,194,255,0.14)', infoBorder: 'rgba(108,194,255,0.50)', neutralBackground: 'rgba(203,191,159,0.12)', neutralBorder: 'rgba(203,191,159,0.40)',
        buttonBackground: '#2C2736', buttonDisabled: '#3A3446', inputBackground: '#121016', switchActive: '#4FE07F', syntaxKeyword: '#C9B5FF', syntaxString: '#4FE07F', syntaxComment: '#A39A80', syntaxNumber: '#FFD43B', syntaxFunction: '#6CC2FF', diffAddedForeground: '#BDF5CE', diffRemovedForeground: '#FFCBBF', diffHunkForeground: '#CBBF9F', permissionPlan: '#5FD6DC', permissionReadOnly: '#6CC2FF', overlayScrimSoft: 'rgba(8,7,10,0.60)', overlayScrim: 'rgba(8,7,10,0.76)', overlayScrimStrong: 'rgba(8,7,10,0.88)', overlayScrimWizard: 'rgba(8,7,10,0.80)',
    }, {
        'border.subtle': 'rgba(255,241,207,0.16)', 'composer.chipTint': '#CBBF9F',
        'state.active.onTint': '#FFDF70', 'state.success.onTint': '#7DEBA0', 'state.warning.onTint': '#FFDF70', 'state.danger.onTint': '#FFA48E', 'state.info.onTint': '#94D3FF', 'state.neutral.onTint': '#D5CAAC',
        'control.button.primary.background': '#FFD43B', 'control.button.primary.foreground': '#121016',
        'control.fab.background': '#FFD43B', 'control.fab.backgroundPressed': '#F2C01E', 'control.fab.foreground': '#121016',
        'control.switch.thumb.active': '#121016', 'control.switch.thumb.inactive': '#CBBF9F', 'control.radio.active': '#FFD43B',
        ...DARK_SCREEN_ANSI,
        'terminalScreen.background': '#15121B', 'terminalScreen.foreground': '#F2EEE4', 'terminalScreen.cursor': '#FFD43B', 'terminalScreen.selection': '#4A4022',
    }, 'bold'),
    createLightProfile('boldLight', 'Bold Lines Light', {
        canvas: '#FFE9B0', base: '#FFFFFF', inset: '#FFF6DF', elevated: '#FFFFFF', selected: '#FFE17A', pressed: '#FFF0C4',
        pressedOverlay: 'rgba(18,16,22,0.06)', sectionTint: 'transparent', ripple: 'rgba(18,16,22,0.10)', borderDefault: 'rgba(18,16,22,0.30)', borderSurface: '#121016', borderStrong: '#121016', borderModal: '#121016', highlight: 'transparent',
        textPrimary: '#121016', textSecondary: '#3F3A4C', textTertiary: '#4F4960', textLink: '#A8134A', textDestructive: '#A8241A', textPlaceholder: '#625C72', textDisabled: '#9A93A3',
        activeBackground: '#FFE17A', activeBorder: '#121016', activeForeground: '#121016', successForeground: '#0C5A2C', successBackground: 'rgba(12,90,44,0.12)', successBorder: 'rgba(12,90,44,0.50)', warningForeground: '#6B4700', warningBackground: 'rgba(107,71,0,0.13)', warningBorder: 'rgba(107,71,0,0.50)', dangerForeground: '#A8241A', dangerBackground: 'rgba(168,36,26,0.11)', dangerBorder: 'rgba(168,36,26,0.50)', infoForeground: '#0A4F94', infoBackground: 'rgba(10,79,148,0.11)', infoBorder: 'rgba(10,79,148,0.50)', neutralBackground: 'rgba(18,16,22,0.08)', neutralBorder: 'rgba(18,16,22,0.40)',
        buttonBackground: '#FFF0C4', buttonDisabled: '#E9D9AE', inputBackground: '#FFFFFF', switchActive: '#121016', syntaxKeyword: '#6B2FA8', syntaxString: '#0C5A2C', syntaxComment: '#625C72', syntaxNumber: '#6B4700', syntaxFunction: '#0A4F94', diffAddedForeground: '#0A4522', diffRemovedForeground: '#841A12', diffHunkForeground: '#3F3A4C', permissionPlan: '#0B565E', permissionReadOnly: '#0A4F94', overlayScrimSoft: 'rgba(18,16,22,0.26)', overlayScrim: 'rgba(18,16,22,0.50)', overlayScrimStrong: 'rgba(18,16,22,0.62)', overlayScrimWizard: 'rgba(18,16,22,0.48)',
    }, {
        'border.subtle': 'rgba(18,16,22,0.16)', 'composer.chipTint': '#3F3A4C',
        'state.active.onTint': '#121016', 'state.success.onTint': '#0A4522', 'state.warning.onTint': '#4F3500', 'state.danger.onTint': '#841A12', 'state.info.onTint': '#083E75', 'state.neutral.onTint': '#312D3C',
        'control.button.primary.background': '#FFD43B', 'control.button.primary.foreground': '#121016',
        'control.fab.background': '#FFD43B', 'control.fab.backgroundPressed': '#F2C01E', 'control.fab.foreground': '#121016',
        'control.switch.thumb.active': '#FFD43B', 'control.switch.thumb.inactive': '#3F3A4C', 'control.radio.active': '#121016',
        'overlay.foreground': '#FFFFFF', 'overlay.secondaryForeground': 'rgba(255,255,255,0.90)',
        ...DARK_SCREEN_ANSI,
        'terminalScreen.background': '#15121B', 'terminalScreen.foreground': '#F2EEE4', 'terminalScreen.cursor': '#FFD43B', 'terminalScreen.selection': '#4A4022',
    }, 'bold'),
];

/** The built-in themes that change the whole look, not only the colors: each names its skin (`theme/skins`). */
export const SKIN_THEME_PROFILES: readonly BuiltInThemeProfileDefinition[] = [
    ...TERMINAL_THEME_PROFILES,
    ...FLOATING_THEME_PROFILES,
    ...PRINT_THEME_PROFILES,
    ...PIXEL_THEME_PROFILES,
    ...BOLD_THEME_PROFILES,
];
