import * as React from 'react';
import { View } from 'react-native';

import { usePageSkin } from '@/theme/skins/ThemeSkinContext';

/** The top of the page's frame, in a skin that has one: the first thing on the page's bar, so all else on it covers the line. */
export function PageBarLine() {
    const page = usePageSkin();
    return page?.barLine ? <View testID="page-bar-line" pointerEvents="none" style={page.barLine} /> : null;
}

/** The top of a page without a bar of its own. */
export function EmptyPageBar() {
    const page = usePageSkin();
    return page ? <View style={[page.bar, { height: page.barHeight }]}><PageBarLine /></View> : null;
}
