import * as React from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { ProjectMapStageHandle, ProjectMapStageProps } from './projectMapStageTypes';
import { distanceIntoView } from './projectMapViewport';

type Box = Readonly<{ x: number; y: number; width: number; height: number }>;

const measure = (view: View) => new Promise<Box>((resolve) => {
    view.measureInWindow((x, y, width, height) => resolve({ x, y, width, height }));
});

const styles = StyleSheet.create({
    fill: { flex: 1 },
    grow: { flexGrow: 1 },
});

export const ProjectMapStage = React.forwardRef<ProjectMapStageHandle, ProjectMapStageProps>(function ProjectMapStage(props, ref) {
    const { onDrawn, onPressEmpty, stacked } = props;
    const stage = React.useRef<View>(null);
    const down = React.useRef<ScrollView>(null);
    const across = React.useRef<ScrollView>(null);
    const at = React.useRef({ x: 0, y: 0 });
    const room = React.useRef<Readonly<{ width: number; height: number }> | null>(null);
    const drawn = React.useRef(false);

    React.useImperativeHandle(ref, () => {
        const move = async (card: View, distance: (at: number, size: number, room: number) => number, animated: boolean) => {
            if (!stage.current) return;
            const [around, place] = await Promise.all([measure(stage.current), measure(card)]);
            const x = distance(place.x - around.x, place.width, around.width);
            const y = distance(place.y - around.y, place.height, around.height);
            if (y !== 0) down.current?.scrollTo({ y: Math.max(0, at.current.y + y), animated });
            if (x !== 0) across.current?.scrollTo({ x: Math.max(0, at.current.x + x), animated });
        };
        // The map may just have been drawn anew, or the panel beside it: where things are is known one frame later.
        const moveSoon = (...where: Parameters<typeof move>) => requestAnimationFrame(() => { void move(...where); });
        return {
            reveal: (card) => {
                moveSoon(card, distanceIntoView, true);
                return null;
            },
            centre: (card) => { moveSoon(card, (from, size, space) => from + size / 2 - space / 2, false); },
            // Fingers need the cards as large as they are drawn, and nothing lies over the map.
            room: () => null,
            zoom: () => {},
            fit: () => {},
        };
    }, []);

    const map = (
        <Pressable accessible={false} onPress={onPressEmpty} style={styles.grow}>
            {props.children}
        </Pressable>
    );
    return (
        <View
            ref={stage}
            style={styles.fill}
            onLayout={(event) => {
                const { width, height } = event.nativeEvent.layout;
                room.current = { width, height };
            }}
        >
            <ScrollView
                ref={down}
                testID="project-map-stage"
                contentContainerStyle={styles.grow}
                keyboardShouldPersistTaps="handled"
                scrollEventThrottle={16}
                onScroll={(event) => { at.current.y = event.nativeEvent.contentOffset.y; }}
                onContentSizeChange={(_width, height) => {
                    if (drawn.current) return;
                    drawn.current = true;
                    onDrawn(0, room.current !== null && height <= room.current.height);
                }}
            >
                {stacked ? map : (
                    <ScrollView
                        ref={across}
                        horizontal
                        nestedScrollEnabled
                        contentContainerStyle={styles.grow}
                        keyboardShouldPersistTaps="handled"
                        scrollEventThrottle={16}
                        onScroll={(event) => { at.current.x = event.nativeEvent.contentOffset.x; }}
                    >
                        {map}
                    </ScrollView>
                )}
            </ScrollView>
        </View>
    );
});
