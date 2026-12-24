import * as React from 'react';
import { Pressable, View, type TextStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon } from '@/components/ui/icons/Icon';
import { Text, TextInput } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { useIsTablet } from '@/utils/platform/responsive';

const ICON_SIZE = 14;

const stylesheet = StyleSheet.create((theme) => ({
    field: {
        height: 32,
        marginHorizontal: 8,
        marginBottom: 2,
        paddingHorizontal: 10,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 9,
        borderRadius: 6,
        backgroundColor: theme.colors.input.background,
    },
    fieldPhone: {
        height: 40,
    },
    mark: {
        width: ICON_SIZE,
        height: ICON_SIZE,
        alignItems: 'center',
        justifyContent: 'center',
    },
    input: {
        flex: 1,
        minWidth: 0,
        padding: 0,
        fontSize: 13,
        color: theme.colors.input.text,
        ...Typography.default(),
    },
    // Below 16 px a phone's browser zooms the page in when the field is focused.
    inputPhone: {
        fontSize: 16,
    },
    clear: {
        width: 20,
        height: 20,
        alignItems: 'center',
        justifyContent: 'center',
    },
    noMatch: {
        marginHorizontal: 18,
        marginVertical: 8,
        fontSize: 12,
        lineHeight: 16,
        color: theme.colors.text.tertiary,
        ...Typography.default(),
    },
}));

/** The field's own background marks it; the browser's outline inside it would draw a second box. */
const INPUT_NO_OUTLINE_STYLE = { outlineStyle: 'none', outlineWidth: 0 } as unknown as TextStyle;

/** The search of the session list, above the list: it looks through every session, whichever agent the list shows. */
export const SessionListSearchField = React.memo(function SessionListSearchField(props: Readonly<{
    query: string;
    onQueryChange: (query: string) => void;
    /** Clears the search and closes it. */
    onClose: () => void;
    /** Whether the user just opened it, so it takes the keyboard; a search kept from before does not. */
    autoFocus: boolean;
    /** Whether the sessions' contents are still being searched. */
    searching: boolean;
    noMatch: boolean;
    inputRef?: React.Ref<React.ElementRef<typeof TextInput>>;
}>) {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const phone = !useIsTablet();
    const { onClose } = props;
    const handleKeyPress = React.useCallback((event: { nativeEvent?: { key?: string } }) => {
        if (event.nativeEvent?.key === 'Escape') onClose();
    }, [onClose]);

    return (
        <>
            <View testID="session-list-search" style={[styles.field, phone ? styles.fieldPhone : null]}>
                <View style={styles.mark}>
                    {props.searching ? (
                        <ActivitySpinner
                            testID="session-list-memory-search-loading-indicator"
                            size={ICON_SIZE}
                            color={theme.colors.text.secondary}
                            accessibilityElementsHidden={true}
                            importantForAccessibility="no-hide-descendants"
                        />
                    ) : (
                        <Icon name="magnifying-glass" size={ICON_SIZE} color={theme.colors.text.secondary} />
                    )}
                </View>
                <TextInput
                    ref={props.inputRef}
                    testID="session-list-search-input"
                    accessibilityLabel={t('sessionsList.searchSessions')}
                    placeholder={t('sessionsList.searchSessionsPlaceholder')}
                    placeholderTextColor={theme.colors.input.placeholder}
                    value={props.query}
                    onChangeText={props.onQueryChange}
                    onKeyPress={handleKeyPress}
                    autoFocus={props.autoFocus}
                    returnKeyType="search"
                    autoCorrect={false}
                    autoCapitalize="none"
                    style={[styles.input, phone ? styles.inputPhone : null, INPUT_NO_OUTLINE_STYLE]}
                />
                <Pressable
                    testID="session-list-search-clear"
                    accessibilityRole="button"
                    accessibilityLabel={props.query ? t('common.clearSearch') : t('common.close')}
                    onPress={onClose}
                    hitSlop={10}
                    style={styles.clear}
                >
                    <Icon name="x" size={ICON_SIZE} color={theme.colors.text.secondary} />
                </Pressable>
            </View>
            {props.noMatch ? (
                <Text testID="session-list-search-no-match" style={styles.noMatch}>{t('sessionsList.searchNoMatch')}</Text>
            ) : null}
        </>
    );
});
