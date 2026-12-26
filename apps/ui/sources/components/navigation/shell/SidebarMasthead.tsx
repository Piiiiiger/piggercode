import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { useNowMs } from '@/hooks/time/useNowMs';
import { resolveActiveLanguage } from '@/text';
import { resolveConfiguredProductName } from '@/text/productName';
import type { ThemeSkinSidebar } from '@/theme/skins/themeSkin';
import { useThemeSkin } from '@/theme/skins/ThemeSkinContext';
import { getCachedIntlDateTimeFormat } from '@/utils/datetime/cachedIntlFormatters';

const DAY: Intl.DateTimeFormatOptions = { month: 'long', day: 'numeric', weekday: 'long' };

/** The head of the sidebar in a skin that is laid out like a newspaper: the app's name and the day. */
export const SidebarMasthead = React.memo(function SidebarMasthead() {
    const skin = useThemeSkin().sidebar?.masthead;
    return skin ? <Masthead skin={skin} /> : null;
});

/** Apart, so that only a skin with a day in it follows the clock. */
const Masthead = ({ skin }: Readonly<{ skin: NonNullable<ThemeSkinSidebar['masthead']> }>) => {
    const now = useNowMs();
    return (
        <View testID="sidebar-masthead" style={[styles.box, skin.box]}>
            <Text style={skin.name} numberOfLines={1}>{resolveConfiguredProductName()}</Text>
            <Text testID="sidebar-masthead-day" style={skin.day} numberOfLines={1}>
                {getCachedIntlDateTimeFormat(resolveActiveLanguage(), DAY).format(now)}
            </Text>
        </View>
    );
};

const styles = StyleSheet.create(() => ({
    box: {
        flexShrink: 0,
        alignItems: 'center',
    },
}));
