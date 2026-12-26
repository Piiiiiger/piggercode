import type { Theme } from '@/theme';
import { compositeThemeColorOver, parseThemeColor, themeContrastRatio, type ThemeContrastColor } from '../themeContrastMath';
import { createVerticalGradient } from '../verticalGradient';

type ThemeControlGradient = Theme['colors']['button']['primary']['gradient'];

const derivePrimaryButtonGradient = (theme: Theme, baseTheme: Theme): ThemeControlGradient => {
    const primary = theme.colors.button.primary;
    const basePrimary = baseTheme.colors.button.primary;
    if (primary.background === basePrimary.background && primary.tint === basePrimary.tint) {
        return primary.gradient;
    }

    return createVerticalGradient([primary.background, primary.background]);
};

const deriveFabGradient = (theme: Theme, baseTheme: Theme): ThemeControlGradient => {
    const fab = theme.colors.fab;
    const baseFab = baseTheme.colors.fab;
    if (fab.background === baseFab.background && fab.backgroundPressed === baseFab.backgroundPressed) {
        return fab.gradient;
    }

    return createVerticalGradient([fab.background, fab.backgroundPressed]);
};

const deriveSegmentedControlActiveGradient = (theme: Theme, baseTheme: Theme): ThemeControlGradient => {
    const segmentedControl = theme.colors.segmentedControl;
    if (segmentedControl.activeBackground === baseTheme.colors.segmentedControl.activeBackground) {
        return segmentedControl.activeGradient;
    }

    return createVerticalGradient([segmentedControl.activeBackground, segmentedControl.activeBackground]);
};

const deriveStatusColor = (sourceColor: string, baseSourceColor: string, currentStatusColor: string): string => {
    if (sourceColor === baseSourceColor) {
        return currentStatusColor;
    }

    return sourceColor;
};

type ThemeStateColors = Theme['colors']['state'];
type ThemeStateVariant = keyof ThemeStateColors;

/**
 * `state.<variant>.onTint` is the ink for text sitting on that variant's tint. A profile that
 * re-tunes the state hue or its tint without supplying an on-tint ink would otherwise keep the
 * canonical ink and paint a label from a palette the profile no longer uses, so the ink falls
 * back to the profile's own foreground — the pre-`onTint` behaviour, and the same rule
 * `status.*` already follows. An explicit `onTint` override always wins.
 */
const deriveStateOnTint = (state: ThemeStateColors[ThemeStateVariant], baseState: ThemeStateColors[ThemeStateVariant]): string => {
    if (state.onTint !== baseState.onTint) {
        return state.onTint;
    }

    if (state.foreground === baseState.foreground && state.background === baseState.background) {
        return state.onTint;
    }

    return state.foreground;
};

const deriveStateColors = (theme: Theme, baseTheme: Theme): ThemeStateColors => {
    const withOnTint = (variant: ThemeStateVariant) => ({
        ...theme.colors.state[variant],
        onTint: deriveStateOnTint(theme.colors.state[variant], baseTheme.colors.state[variant]),
    });

    return {
        success: withOnTint('success'),
        warning: withOnTint('warning'),
        danger: withOnTint('danger'),
        info: withOnTint('info'),
        neutral: withOnTint('neutral'),
        active: withOnTint('active'),
    };
};

const deriveFeedCardBackground = (theme: Theme, baseTheme: Theme): string => {
    if (theme.colors.feed.card.background !== baseTheme.colors.feed.card.background) {
        return theme.colors.feed.card.background;
    }

    if (theme.colors.surface.elevated === baseTheme.colors.surface.elevated) {
        return theme.colors.feed.card.background;
    }

    return theme.colors.surface.elevated;
};

/** Glass that is the elevated tone in the base theme (the dark one) follows the profile's; light glass stays white. */
const deriveGlassSurface = (glassSurface: string, theme: Theme, baseTheme: Theme): string => (
    glassSurface === baseTheme.colors.surface.elevated ? theme.colors.surface.elevated : glassSurface
);

/** WCAG 1.4.11: what a part of a control needs to show on what is behind it. */
const MIN_CONTROL_CONTRAST = 3;

const paintOver = (color: string, backdrop: ThemeContrastColor): ThemeContrastColor => (
    color.trim() === 'transparent' ? backdrop : compositeThemeColorOver(parseThemeColor(color), backdrop)
);

/**
 * Until 0.4.0 a switch that was off showed the knob for "on", so a profile imported or copied before then can carry an
 * "off" knob nobody ever saw, down to the very color of its track. Where it does not show there, the "on" knob is
 * drawn as before, if that one shows better.
 */
const deriveSwitchOffKnob = ({ switch: { thumb, track }, surface }: Theme['colors'], baseTheme: Theme): string => {
    const page = paintOver(surface.base, parseThemeColor(baseTheme.colors.surface.base));
    const fill = paintOver(track.inactive, page);
    const contrast = (knob: string) => themeContrastRatio(paintOver(knob, fill), fill);
    const own = contrast(thumb.inactive);
    return own < MIN_CONTROL_CONTRAST && contrast(thumb.active) > own ? thumb.active : thumb.inactive;
};

/** The terminal is drawn on the page's color and in the page's ink, except where the profile gives it its own. */
const deriveTerminalScreenColors = (colors: Theme['colors'], explicitOverrides: ReadonlySet<string>): Theme['colors']['terminalScreen'] => {
    const foreground = explicitOverrides.has('terminalScreen.foreground') ? colors.terminalScreen.foreground : colors.text.primary;
    return {
        background: explicitOverrides.has('terminalScreen.background') ? colors.terminalScreen.background : colors.surface.base,
        foreground,
        cursor: explicitOverrides.has('terminalScreen.cursor') ? colors.terminalScreen.cursor : foreground,
        selection: explicitOverrides.has('terminalScreen.selection') ? colors.terminalScreen.selection : colors.surface.selected,
    };
};

export const deriveThemeColors = (theme: Theme, baseTheme: Theme, explicitOverrides: ReadonlySet<string> = new Set()): Theme => ({
    ...theme,
    colors: {
        ...theme.colors,
        button: {
            ...theme.colors.button,
            primary: {
                ...theme.colors.button.primary,
                gradient: derivePrimaryButtonGradient(theme, baseTheme),
            },
        },
        fab: {
            ...theme.colors.fab,
            gradient: deriveFabGradient(theme, baseTheme),
        },
        segmentedControl: {
            ...theme.colors.segmentedControl,
            activeGradient: deriveSegmentedControlActiveGradient(theme, baseTheme),
        },
        // Dots sit on the row surface, so their default ink follows the active ring.
        // Preserve explicit customization even when it equals the base theme's default.
        radio: {
            ...theme.colors.radio,
            dot: explicitOverrides.has('control.radio.dot') ? theme.colors.radio.dot : theme.colors.radio.active,
        },
        switch: {
            ...theme.colors.switch,
            thumb: { ...theme.colors.switch.thumb, inactive: deriveSwitchOffKnob(theme.colors, baseTheme) },
        },
        state: deriveStateColors(theme, baseTheme),
        terminalScreen: deriveTerminalScreenColors(theme.colors, explicitOverrides),
        glass: {
            ...theme.colors.glass,
            composerSurface: deriveGlassSurface(theme.colors.glass.composerSurface, theme, baseTheme),
            panelSurface: deriveGlassSurface(theme.colors.glass.panelSurface, theme, baseTheme),
        },
        feed: {
            ...theme.colors.feed,
            card: {
                ...theme.colors.feed.card,
                background: deriveFeedCardBackground(theme, baseTheme),
            },
        },
        status: {
            connected: deriveStatusColor(
                theme.colors.state.success.foreground,
                baseTheme.colors.state.success.foreground,
                theme.colors.status.connected,
            ),
            actionRequired: deriveStatusColor(
                theme.colors.state.warning.foreground,
                baseTheme.colors.state.warning.foreground,
                theme.colors.status.actionRequired,
            ),
            connecting: deriveStatusColor(
                theme.colors.state.info.foreground,
                baseTheme.colors.state.info.foreground,
                theme.colors.status.connecting,
            ),
            default: deriveStatusColor(
                theme.colors.state.neutral.foreground,
                baseTheme.colors.state.neutral.foreground,
                theme.colors.status.default,
            ),
            disconnected: deriveStatusColor(
                theme.colors.state.neutral.foreground,
                baseTheme.colors.state.neutral.foreground,
                theme.colors.status.disconnected,
            ),
            error: deriveStatusColor(
                theme.colors.state.danger.foreground,
                baseTheme.colors.state.danger.foreground,
                theme.colors.status.error,
            ),
        },
    },
});
