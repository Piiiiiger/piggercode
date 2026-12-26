import * as React from 'react';
import {
    Platform,
    Text as RNText,
    TextInput as RNTextInput,
    type TextInputProps as RNTextInputProps,
    type TextProps as RNTextProps,
    type TextStyle,
} from 'react-native';

import { Typography } from '@/constants/Typography';
import { useLocalSetting } from '@/sync/store/hooks';
import { useThemeSkin } from '@/theme/skins/ThemeSkinContext';

import { useNativeTextSelectable } from './nativeTextSelection';
import { hasOwnFontToInherit, resolveSkinTextFont } from './skinTextFont';
import { scaleTextStyle } from './uiFontScale';

const TextSelectabilityContext = React.createContext<boolean>(false);
/** True inside a text that names its own font, where text without a family inherits that one. */
const InheritedFontContext = React.createContext<boolean>(false);
const WEB_INPUT_NO_OUTLINE_STYLE = {
    outline: 'none',
    outlineStyle: 'none',
    outlineWidth: 0,
    outlineColor: 'transparent',
    boxShadow: 'none',
} as unknown as TextStyle;

/**
 * How much a text scales its own numbers for the chosen text size, and how much the page scales them after it: on the web all
 * styles of a text become a class, and the page scales the classes (`useWebUiFontScale`).
 */
function useTextScales(disabled: boolean): Readonly<{ ownScale: number; pageScale: number }> {
    const setting = useLocalSetting('uiFontScale');
    if (Platform.OS === 'web') return { ownScale: 1, pageScale: setting };
    return { ownScale: disabled ? 1 : setting, pageScale: 1 };
}

export function TextSelectabilityScope(props: Readonly<{ selectable: boolean; children: React.ReactNode }>) {
    return (
        <TextSelectabilityContext.Provider value={props.selectable}>
            {props.children}
        </TextSelectabilityContext.Provider>
    );
}

export type AppTextProps = RNTextProps & Readonly<{
    /**
     * Whether to use the default typography. Set to false to skip the default font.
     * Useful when you want to control typography via `style` (e.g. `Typography.mono()`).
     */
    useDefaultTypography?: boolean;
    /** Whether the text should be selectable. Defaults to false. */
    selectable?: boolean;
    /** Escape hatch for special surfaces (defaults to false). */
    disableUiFontScaling?: boolean;
}>;

export const Text = React.memo(
    React.forwardRef<any, AppTextProps>(function AppText(
        {
            style,
            useDefaultTypography = true,
            selectable,
            disableUiFontScaling = false,
            ...props
        },
        ref
    ) {
        const { ownScale, pageScale } = useTextScales(disableUiFontScaling);
        const selectableFromScope = React.useContext(TextSelectabilityContext);
        const effectiveSelectable = useNativeTextSelectable(selectable ?? selectableFromScope);
        const { accessibilityLabel, testID, ...restProps } = props;

        const skin = useThemeSkin();
        const insideOwnFont = React.useContext(InheritedFontContext);

        const scaledStyle = React.useMemo(() => scaleTextStyle(style as any, ownScale), [ownScale, style]);
        const defaultStyle = useDefaultTypography ? Typography.default() : null;
        const mergedStyle = React.useMemo(() => {
            const out: any[] = [];
            if (defaultStyle) out.push(defaultStyle);
            if (Array.isArray(scaledStyle)) out.push(...scaledStyle);
            else if (scaledStyle) out.push(scaledStyle);
            const skinFont = resolveSkinTextFont(out, skin, !defaultStyle || insideOwnFont, pageScale);
            if (skinFont) out.push(skinFont);
            return out;
        }, [defaultStyle, insideOwnFont, pageScale, scaledStyle, skin]);

        const text = (
            <RNText
                ref={ref}
                style={mergedStyle}
                selectable={effectiveSelectable}
                accessibilityLabel={accessibilityLabel}
                testID={testID}
                {...restProps}
            />
        );
        return hasOwnFontToInherit(scaledStyle)
            ? <InheritedFontContext.Provider value={true}>{text}</InheritedFontContext.Provider>
            : text;
    })
);

export type AppTextInputProps = RNTextInputProps & Readonly<{
    useDefaultTypography?: boolean;
    disableUiFontScaling?: boolean;
}>;

export const TextInput = React.memo(
    React.forwardRef<any, AppTextInputProps>(function AppTextInput(
        { style, useDefaultTypography = true, disableUiFontScaling = false, ...props },
        ref
    ) {
        const { ownScale, pageScale } = useTextScales(disableUiFontScaling);
        const { accessibilityLabel, testID, ...restProps } = props;

        const skin = useThemeSkin();

        const scaledStyle = React.useMemo(() => scaleTextStyle(style as any, ownScale) as TextStyle, [ownScale, style]);
        const defaultStyle = useDefaultTypography ? Typography.default() : null;
        const mergedStyle = React.useMemo(() => {
            const out: any[] = [];
            if (defaultStyle) out.push(defaultStyle);
            if (Array.isArray(scaledStyle)) out.push(...scaledStyle);
            else if (scaledStyle) out.push(scaledStyle);
            const skinFont = resolveSkinTextFont(out, skin, !defaultStyle, pageScale);
            if (skinFont) out.push(skinFont);
            if (Platform.OS === 'web') out.push(WEB_INPUT_NO_OUTLINE_STYLE);
            return out;
        }, [defaultStyle, pageScale, scaledStyle, skin]);

        return (
            <RNTextInput
                ref={ref}
                style={mergedStyle}
                accessibilityLabel={accessibilityLabel}
                testID={testID}
                {...restProps}
            />
        );
    })
);
