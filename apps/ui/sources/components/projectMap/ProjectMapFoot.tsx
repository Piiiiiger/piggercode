import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { IconAction } from '@/components/ui/buttons/IconAction';
import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { linesOffTheProjectMap } from '@piggercode/protocol';
import { t } from '@/text';

import { useProjectMap } from './projectMapContext';

const stylesheet = StyleSheet.create((theme) => ({
    foot: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        minHeight: 32,
        paddingVertical: 2,
        paddingHorizontal: 16,
    },
    path: {
        flexShrink: 1,
        minWidth: 0,
        fontSize: 11,
        lineHeight: 16,
        color: theme.colors.text.secondary,
        ...Typography.mono(),
    },
    offMap: {
        fontSize: 12,
        lineHeight: 18,
        color: theme.colors.text.link,
    },
    offMapButton: {
        flexShrink: 0,
    },
    zoom: {
        flexShrink: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 2,
        marginLeft: 'auto',
    },
    percent: {
        minWidth: 40,
        fontSize: 12,
        lineHeight: 18,
        textAlign: 'center',
        fontVariant: ['tabular-nums'],
        color: theme.colors.text.secondary,
    },
}));

type ProjectMapZoom = Readonly<{
    store: StoreApi<{ scale: number }>;
    by: (larger: boolean) => void;
    fit: () => void;
}>;

function ProjectMapZoomControls({ store, by, fit }: ProjectMapZoom) {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const percent = useStore(store, ({ scale }) => Math.round(scale * 100));
    const color = theme.colors.text.secondary;
    return (
        <View style={styles.zoom}>
            <IconAction testID="project-map-zoom-out" size="sm" accessibilityLabel={t('projectMap.zoomOut')} onPress={() => by(false)}>
                <Icon name="minus" size={ICON_SIZE.sm} color={color} />
            </IconAction>
            <Text testID="project-map-scale" style={styles.percent}>{`${percent}%`}</Text>
            <IconAction testID="project-map-zoom-in" size="sm" accessibilityLabel={t('projectMap.zoomIn')} onPress={() => by(true)}>
                <Icon name="plus" size={ICON_SIZE.sm} color={color} />
            </IconAction>
            <ToolbarButton testID="project-map-fit" label={t('projectMap.fit')} onPress={fit} />
        </View>
    );
}

export type ProjectMapFootProps = Readonly<{
    /** Where the file is, as the user would say it. */
    place: string;
    onOpenText: () => void;
    /** Not where the map is a list, nor under fingers. */
    zoom?: ProjectMapZoom;
}>;

/** Under the map: its file, what of that the map does not show, and how large the map is drawn. */
export function ProjectMapFoot({ place, onOpenText, zoom }: ProjectMapFootProps) {
    const styles = stylesheet;
    const doc = useProjectMap((state) => state.doc);
    const offMap = React.useMemo(() => linesOffTheProjectMap(doc), [doc]);
    return (
        <View style={styles.foot}>
            <Text testID="project-map-place" numberOfLines={1} ellipsizeMode="middle" style={styles.path}>{place}</Text>
            {offMap > 0 ? (
                <Pressable testID="project-map-off-map" role="button" hitSlop={8} onPress={onOpenText} style={styles.offMapButton}>
                    <Text style={styles.offMap}>{t('projectMap.offMap', { count: offMap })}</Text>
                </Pressable>
            ) : null}
            {zoom ? <ProjectMapZoomControls {...zoom} /> : null}
        </View>
    );
}
