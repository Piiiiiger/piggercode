import * as React from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { ProjectMapStageHandle, ProjectMapStageProps } from './projectMapStageTypes';

type Box = Readonly<{ x: number; y: number; width: number; height: number }>;

const measure = (view: View) => new Promise<Box>((resolve) => {
    view.measureInWindow((x, y, width, height) => resolve({ x, y, width, height }));
});

/** Room kept around a card that is scrolled to. */
const MARGIN = 28;

/** How far to scroll for a card from `at` to `at + size` to be inside a stage from 0 to `room`. */
function distanceIntoView(at: number, size: number, room: number): number {
    if (at < MARGIN || size > room) return at - MARGIN;
    return Math.max(0, at + size + MARGIN - room);
}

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
        return {
            reveal: (card) => { void move(card, distanceIntoView, true); },
            // The map may just have been drawn anew: where things are is known one frame later.
            centre: (card) => {
                requestAnimationFrame(() => { void move(card, (from, size, space) => from + size / 2 - space / 2, false); });
            },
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
                    onDrawn(room.current !== null && height <= room.current.height);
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
