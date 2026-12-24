import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { FieldItem } from '@/components/ui/forms/FieldItem';
import { MultiTextInput } from '@/components/ui/forms/MultiTextInput';
import { SETTINGS_TEXT_INPUT_METRICS } from '@/components/ui/forms/settingsTextInputMetrics';
import { Text, TextInput } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

import { useProjectMap } from '../projectMapContext';

const stylesheet = StyleSheet.create((theme) => ({
    box: {
        minHeight: Platform.OS === 'web' ? 34 : 44,
        justifyContent: 'center',
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        borderRadius: 8,
        backgroundColor: theme.colors.surface.base,
    },
    boxFocused: {
        borderColor: theme.colors.focus.ring,
    },
    input: {
        paddingVertical: 6,
        paddingHorizontal: 10,
        fontSize: SETTINGS_TEXT_INPUT_METRICS.fontSize,
        color: theme.colors.text.primary,
    },
    reading: {
        fontSize: SETTINGS_TEXT_INPUT_METRICS.fontSize,
        lineHeight: SETTINGS_TEXT_INPUT_METRICS.lineHeight,
        color: theme.colors.text.primary,
    },
    path: {
        ...Typography.mono(),
        fontSize: 12.5,
    },
    label: {
        letterSpacing: 0,
        fontWeight: '400',
    },
}));

export type ProjectMapFieldProps = Readonly<{
    testID: string;
    label: string;
    value: string;
    /** `lines`: as many as wanted. `growing`: one line of text that may need several to show. */
    kind?: 'line' | 'growing' | 'lines' | 'path';
    /** Gives the map what was typed; returns it the way the map holds it. */
    onType: (text: string) => string;
    onDone: () => void;
    inputRef?: React.Ref<{ focus: () => void }>;
}>;

/**
 * Something that can be said about an item. It shows what is typed as it is typed, while the map takes it tidied.
 * Once the map says something else (undone, or changed by somebody else), that is what it shows, also when the
 * field was never left. On a map that is only to be read it is plain text, and nothing when there is nothing to read.
 */
export function ProjectMapField(props: ProjectMapFieldProps) {
    const { kind = 'line', onType, onDone } = props;
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const editable = useProjectMap((state) => state.editable);
    const [typed, setTyped] = React.useState<Readonly<{ text: string; held: string }> | null>(null);
    const [focused, setFocused] = React.useState(false);
    const input = React.useRef<{ focus: () => void; blur: () => void }>(null);
    React.useImperativeHandle(props.inputRef, () => ({ focus: () => input.current?.focus() }), []);

    const value = typed && typed.held === props.value ? typed.text : props.value;
    const change = (text: string) => setTyped({ text, held: onType(text) });
    const finish = () => {
        setFocused(false);
        setTyped(null);
        onDone();
    };
    if (!editable) {
        return props.value ? (
            <FieldItem label={props.label} labelStyle={styles.label}>
                <Text testID={props.testID} selectable style={[styles.reading, kind === 'path' ? styles.path : null]}>{props.value}</Text>
            </FieldItem>
        ) : null;
    }
    return (
        <FieldItem label={props.label} labelStyle={styles.label}>
            <View style={[styles.box, focused ? styles.boxFocused : null]}>
                {kind === 'growing' || kind === 'lines' ? (
                    <MultiTextInput
                        ref={input as React.Ref<never>}
                        testID={props.testID}
                        accessibilityLabel={props.label}
                        value={value}
                        onChangeText={change}
                        onFocus={() => setFocused(true)}
                        onBlur={finish}
                        maxHeight={180}
                        paddingTop={6}
                        paddingBottom={6}
                        paddingLeft={10}
                        paddingRight={10}
                        textStyle={{ fontSize: SETTINGS_TEXT_INPUT_METRICS.fontSize, lineHeight: SETTINGS_TEXT_INPUT_METRICS.lineHeight }}
                        onKeyPress={kind === 'growing' ? (event) => {
                            if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return false;
                            input.current?.blur();
                            return true;
                        } : undefined}
                    />
                ) : (
                    <TextInput
                        ref={input}
                        testID={props.testID}
                        accessibilityLabel={props.label}
                        value={value}
                        onChangeText={change}
                        onFocus={() => setFocused(true)}
                        onBlur={finish}
                        onSubmitEditing={() => input.current?.blur()}
                        autoComplete="off"
                        placeholderTextColor={theme.colors.text.secondary}
                        {...(kind === 'path' ? { autoCapitalize: 'none', autoCorrect: false, spellCheck: false } as const : null)}
                        style={[styles.input, kind === 'path' ? styles.path : null]}
                    />
                )}
            </View>
        </FieldItem>
    );
}
