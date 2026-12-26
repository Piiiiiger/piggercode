import * as React from 'react';
import { expect, it, vi } from 'vitest';

import { flattenTestStyle, renderScreen } from '@/dev/testkit';

const platform = vi.hoisted(() => ({ OS: 'web' as string }));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: {
            get OS() {
                return platform.OS;
            },
            select: (options: Record<string, unknown>) => options[platform.OS] ?? options.default,
        },
        Text: (props: Record<string, unknown>) => React.createElement('RNText', props, props.children as React.ReactNode),
        TextInput: (props: Record<string, unknown>) => React.createElement('RNTextInput', props),
    });
});

vi.mock('@/sync/store/hooks', () => ({ useLocalSetting: () => 1.1 }));

// On the web a text's styles become a class, and `useWebUiFontScale` scales every class.
it.each([['web', 14, 20], ['android', 15.4, 22]] as const)('scales a text once for the chosen text size on %s', async (os, fontSize, lineHeight) => {
    const { Text, TextInput } = await import('./Text');
    platform.OS = os;
    const style = { fontSize: 14, lineHeight: 20 };
    const screen = await renderScreen(<><Text style={style}>a</Text><TextInput style={style} /></>);

    for (const type of ['RNText', 'RNTextInput']) {
        expect(flattenTestStyle(screen.findByType(type as never).props.style)).toMatchObject({ fontSize, lineHeight });
    }
});
