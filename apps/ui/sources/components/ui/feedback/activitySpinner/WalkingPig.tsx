import * as React from 'react';
import { Animated, PixelRatio, Platform, View, type ViewProps, type ViewStyle } from 'react-native';

import { PIG_COLORS, PIG_STEPS, PIG_STEP_SIZE } from '@/components/ui/pixelArt/pigPictures';
import { PixelArt } from '@/components/ui/pixelArt/PixelArt';
import type { LoadingIndicatorSpeedId } from '@/sync/domains/settings/registry/local/loadingIndicatorStyleSetting';

import { useDotSpinnerCycleClock } from './dotSpinnerClock';
import type { DotSpinnerMotion } from './dotSpinnerMotion';
import { DOT_SPINNER_SPEED_RATES } from './dotSpinnerStyles';

/** Two steps at normal speed. */
const WALK_MS = 700;

type WebAnimationStyle = ViewStyle & {
    animationDuration?: string;
    animationIterationCount?: string;
    animationName?: string;
    animationTimingFunction?: string;
};

/** Both steps side by side, moved past the window by one step at a time (`theme.css`). */
function webWalk(cycleMs: number): WebAnimationStyle {
    return {
        animationName: 'happierActivitySpinnerFilmstrip',
        animationDuration: `${cycleMs}ms`,
        animationTimingFunction: 'steps(2, end)',
        animationIterationCount: 'infinite',
    };
}

/** Which of the two steps shows, on the shared clock: each for its half of the walk. */
const SHOWN: readonly [number[], number[]] = [[1, 1, 0, 0], [0, 0, 1, 1]];

/**
 * The pig on its way, in its own colours: a mark for "in progress" about as wide as the spinner's size, of whole dots of
 * the screen. Where nothing should move, reduced motion included, it stands.
 */
export function WalkingPig(props: Readonly<{
    size: number;
    speed: LoadingIndicatorSpeedId;
    motion: DotSpinnerMotion;
    hidden: boolean;
    viewProps: ViewProps;
}>) {
    const { size, viewProps } = props;
    const dot = Math.max(PixelRatio.roundToNearestPixel(size / PIG_STEP_SIZE.columns), 1 / PixelRatio.get());
    const width = dot * PIG_STEP_SIZE.columns;
    const cycleMs = Math.round(WALK_MS / DOT_SPINNER_SPEED_RATES[props.speed]);
    const walks = props.motion === 'animate' && !props.hidden;
    const clock = useDotSpinnerCycleClock(cycleMs, walks && Platform.OS !== 'web');
    const testID = viewProps.testID ? `${viewProps.testID}:pig` : undefined;
    const steps = PIG_STEPS.map((picture, index) => <PixelArt key={index} picture={picture} colors={PIG_COLORS} dot={dot} />);
    return (
        <View {...viewProps} style={[{ width: size, height: size, alignSelf: 'center', alignItems: 'center', justifyContent: 'center' }, viewProps.style]}>
            {props.hidden ? null : (
                <View testID={testID} style={{ width, height: dot * PIG_STEP_SIZE.rows, overflow: 'hidden' }}>
                    {Platform.OS === 'web' ? (
                        <View testID={testID ? `${testID}:steps` : undefined} style={[{ width: 2 * width, flexDirection: 'row' }, walks ? webWalk(cycleMs) : null]}>
                            {steps}
                        </View>
                    ) : !walks ? steps[0] : steps.map((step, index) => (
                        <Animated.View
                            key={index}
                            style={{ position: 'absolute', opacity: clock.interpolate({ inputRange: [0, 0.499, 0.5, 1], outputRange: SHOWN[index]! }) }}
                        >
                            {step}
                        </Animated.View>
                    ))}
                </View>
            )}
        </View>
    );
}
