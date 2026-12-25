import { afterEach, describe, expect, it } from 'vitest';

import { setPreferredLanguageFromSettings } from '@/text';

import type { Metadata } from '../state/storageTypes';
import {
    computeSessionConfigOptionControls,
    computeSessionConfigOptionControlsForProvider,
} from './configOptionsControl';

function createMetadata(overrides: Partial<Metadata> = {}): Metadata {
    return {
        path: '/tmp',
        host: 'h',
        ...overrides,
    } as Metadata;
}

describe('computeSessionConfigOptionControls', () => {
    it('hides model config options from override controls when model options own them', () => {
        const res = computeSessionConfigOptionControlsForProvider({
            providerId: 'codex',
            hideModeOption: true,
            hideModelOption: true,
            configOptions: [
                {
                    id: 'mode',
                    name: 'Mode',
                    type: 'select',
                    currentValue: 'agent',
                    options: [{ value: 'agent', name: 'Agent' }],
                },
                {
                    id: 'model',
                    name: 'Model',
                    type: 'select',
                    currentValue: 'composer-2.5',
                    options: [{ value: 'composer-2.5', name: 'Composer 2.5' }],
                },
                {
                    id: 'fast',
                    name: 'Fast',
                    description: 'Faster speeds.',
                    category: 'model_config',
                    type: 'select',
                    currentValue: 'true',
                    options: [
                        { value: 'false', name: 'Off' },
                        { value: 'true', name: 'Fast' },
                    ],
                },
                {
                    id: 'telemetry',
                    name: 'Telemetry',
                    type: 'boolean',
                    currentValue: 'false',
                },
            ],
        });

        expect(res?.map((control) => control.option.id)).toEqual(['telemetry']);
    });

});

describe('names of model options', () => {
    afterEach(() => {
        setPreferredLanguageFromSettings(null);
    });

    it('shows the options the machines name in English in the language of the app', () => {
        const controls = () => computeSessionConfigOptionControlsForProvider({
            providerId: 'codex',
            configOptions: [
                {
                    id: 'reasoning_effort', name: 'Thinking', type: 'select', currentValue: 'high',
                    options: [{ value: 'high', name: 'High' }, { value: 'xhigh', name: 'Extra high' }],
                },
                {
                    id: 'service_tier', name: 'Speed', type: 'select', currentValue: 'standard',
                    options: [{ value: 'standard', name: 'Standard' }, { value: 'fast', name: 'Fast' }],
                },
                { id: 'ultracode', name: 'Ultracode', description: 'Dynamic workflows on every task.', type: 'boolean', currentValue: 'false' },
                { id: 'something_newer', name: 'Something newer', description: 'Said by the machine.', type: 'boolean', currentValue: 'false' },
            ],
        })?.map(({ option }) => [option.name, option.description, option.options?.map((choice) => choice.name)]);

        setPreferredLanguageFromSettings('zh-Hans');
        expect(controls()).toEqual([
            // The levels keep the names the command line programs use for them.
            ['思考强度', undefined, ['High', 'XHigh']],
            ['速度', undefined, ['标准', '快速']],
            ['Ultracode', expect.stringMatching(/[\u4e00-\u9fff]/), undefined],
            ['Something newer', 'Said by the machine.', undefined],
        ]);
        setPreferredLanguageFromSettings('en');
        expect(controls()?.[1]).toEqual(['Speed', undefined, ['Standard', 'Fast']]);
    });
});

describe('reasoning effort control with ultracode on', () => {
    const configOptions = [
        {
            id: 'reasoning_effort',
            name: 'Thinking',
            type: 'select',
            currentValue: 'high',
            options: [
                { value: 'high', name: 'High' },
                { value: 'xhigh', name: 'XHigh' },
            ],
        },
        { id: 'ultracode', name: 'Ultracode', type: 'boolean', currentValue: 'false' },
    ];

    it('keeps Thinking selectable while Ultracode is on, since Claude keeps the chosen level', () => {
        // Claude Code 2.1.336: `/effort ultracode on` prints "Effort stays <level>".
        const controls = computeSessionConfigOptionControlsForProvider({
            providerId: 'claude',
            configOptions,
            overrides: { ultracode: { value: 'true' } },
        });
        const effort = controls?.find((control) => control.option.id === 'reasoning_effort');
        expect(effort).toBeDefined();
        expect(effort).not.toHaveProperty('disabled');
        expect(effort).not.toHaveProperty('disabledByOptionName');
    });
});
