import React from 'react';
import { expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'android' }, {
        Switch: (props: Record<string, unknown>) => React.createElement('NativeSwitch', props),
    });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock({ theme: { colors: { switch: { thumb: { active: 'knob on', inactive: 'knob off' } } } } });
});

it('gives the platform switch that is off the knob color for off', async () => {
    const { Switch } = await import('./Switch');
    const knobColor = async (value: boolean) => {
        const screen = await renderScreen(<Switch value={value} testID="settings-toggle" />);
        return screen.findByType('NativeSwitch' as never).props.thumbColor;
    };

    expect(await knobColor(false)).toBe('knob off');
    expect(await knobColor(true)).toBe('knob on');
});
