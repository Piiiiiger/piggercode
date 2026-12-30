import React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnvPreviewSecretsPolicy, PreviewEnvValue } from '@/sync/ops';
import { renderScreen } from '@/dev/testkit';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { InlineAddExpander } from '@/components/ui/forms/InlineAddExpander';
import { installProfilesCommonModuleMocks } from '../profilesTestHelpers';
import { EnvironmentVariablesList } from './EnvironmentVariablesList';

(
    globalThis as typeof globalThis & {
        IS_REACT_ACT_ENVIRONMENT?: boolean;
    }
).IS_REACT_ACT_ENVIRONMENT = true;

installProfilesCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Pressable: 'Pressable',
            TextInput: 'TextInput',
        });
    },
});

type EnvironmentVariablesHookResult = {
    variables: Record<string, string | null>;
    meta: Record<string, PreviewEnvValue>;
    policy: EnvPreviewSecretsPolicy | null;
    isPreviewEnvSupported: boolean;
    isLoading: boolean;
};

const useEnvironmentVariablesMock = vi.fn(
    (
        _machineId: string | null,
        _refs: string[],
        _options?: { extraEnv?: Record<string, string>; sensitiveKeys?: string[] },
    ): EnvironmentVariablesHookResult => ({
        variables: {},
        meta: {},
        policy: null,
        isPreviewEnvSupported: false,
        isLoading: false,
    }),
);
const environmentVariableCardProps: Array<Record<string, unknown>> = [];

vi.mock('@/hooks/server/useEnvironmentVariables', () => ({
    useEnvironmentVariables: (
        machineId: string | null,
        refs: string[],
        options?: { extraEnv?: Record<string, string>; sensitiveKeys?: string[] },
    ) => useEnvironmentVariablesMock(machineId, refs, options),
}));

vi.mock('@expo/vector-icons', () => ({
    Ionicons: (props: Record<string, unknown>) => React.createElement('Ionicons', props),
}));

vi.mock('@/components/ui/lists/Item', () => ({
    Item: (props: Record<string, unknown>) => React.createElement('Item', props),
}));

vi.mock('./EnvironmentVariableCard', () => ({
    EnvironmentVariableCard: (props: Record<string, unknown>) => {
        environmentVariableCardProps.push(props);
        return React.createElement('EnvironmentVariableCard', props);
    },
}));

type UseEnvironmentVariablesArgs = [
    string | null,
    string[],
    { extraEnv?: Record<string, string>; sensitiveKeys?: string[] } | undefined,
];

async function renderList(params: {
    environmentVariables: Array<{ name: string; value: string; isSecret?: boolean }>;
    onChange?: ReturnType<typeof vi.fn<(next: Array<{ name: string; value: string; isSecret?: boolean }>) => void>>;
}) {
    const onChange =
        params.onChange ??
        vi.fn<(next: Array<{ name: string; value: string; isSecret?: boolean }>) => void>();
    const screen = await renderScreen(
        React.createElement(EnvironmentVariablesList, {
            environmentVariables: params.environmentVariables,
            machineId: 'machine-1',
            onChange,
            sourceRequirementsByName: {},
            onUpdateSourceRequirement: () => {},
            getDefaultSecretNameForSourceVar: () => null,
            onPickDefaultSecretForSourceVar: () => {},
        }),
    );
    return { screen, onChange };
}

function getLastUseEnvironmentVariablesCall(): UseEnvironmentVariablesArgs {
    const call = useEnvironmentVariablesMock.mock.calls.at(-1);
    expect(call).toBeTruthy();
    return call as UseEnvironmentVariablesArgs;
}

describe('EnvironmentVariablesList', () => {
    beforeEach(() => {
        useEnvironmentVariablesMock.mockClear();
        environmentVariableCardProps.length = 0;
    });

    describe('inline add interaction', () => {
        it('adds a variable via the inline expander', async () => {
            const { screen, onChange } = await renderList({ environmentVariables: [] });

            const addExpander = screen.findByType(InlineAddExpander);
            expect(addExpander).toBeTruthy();

            await act(async () => {
                addExpander.props.onOpenChange(true);
                await flushHookEffects({ cycles: 1, turns: 1 });
            });

            const textInputs = screen.findAllByType('TextInput');
            const nameInput = textInputs[0];
            const valueInput = textInputs[1];
            expect(nameInput).toBeTruthy();
            expect(valueInput).toBeTruthy();

            await act(async () => {
                nameInput.props.onChangeText?.('FOO');
                valueInput.props.onChangeText?.('bar');
                await flushHookEffects({ cycles: 1, turns: 1 });
            });

            const saveButton = screen.findByProps({ accessibilityLabel: 'common.save' });

            await act(async () => {
                saveButton.props.onPress?.();
                await flushHookEffects({ cycles: 1, turns: 1 });
            });

            expect(onChange).toHaveBeenCalledTimes(1);
            expect(onChange.mock.calls[0]?.[0]).toEqual([{ name: 'FOO', value: 'bar' }]);
        });
    });

    describe('sensitive key propagation', () => {
        it('takes everything a secret-like variable refers to as secret, too', async () => {
            await renderList({
                environmentVariables: [
                    { name: 'MY_TOKEN', value: '${MAGIC}' },
                    { name: 'BAR', value: '${HOME}' },
                ],
            });

            const [_machineId, keys, options] = getLastUseEnvironmentVariablesCall();
            expect(keys).toEqual(expect.arrayContaining(['MY_TOKEN', 'BAR', 'MAGIC', 'HOME']));
            expect(options?.sensitiveKeys).toEqual(['MY_TOKEN', 'MAGIC']);
            expect(environmentVariableCardProps.map((props) => props.isSecret)).toEqual([true, false]);
        });

        it('respects daemon-forced sensitivity in card props', async () => {
            useEnvironmentVariablesMock.mockReturnValueOnce({
                variables: {},
                meta: {
                    AUTH_MODE: {
                        value: null,
                        isSet: true,
                        isSensitive: true,
                        isForcedSensitive: true,
                        sensitivitySource: 'forced',
                        display: 'hidden',
                    },
                },
                policy: 'none',
                isPreviewEnvSupported: true,
                isLoading: false,
            });

            await renderList({
                environmentVariables: [{ name: 'AUTH_MODE', value: 'interactive', isSecret: false }],
            });

            expect(environmentVariableCardProps).toHaveLength(1);
            expect(environmentVariableCardProps[0]?.isSecret).toBe(true);
            expect(environmentVariableCardProps[0]?.isForcedSensitive).toBe(true);
            expect(environmentVariableCardProps[0]?.secretOverride).toBe(false);
        });
    });
});
