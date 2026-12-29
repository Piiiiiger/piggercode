import { describe, expect, it } from 'vitest';

import { buildCatalogModelList } from './providerDetailsInfo';

describe('providerDetailsInfo', () => {
    it('builds a de-duplicated catalog model list with default first', () => {
        expect(buildCatalogModelList({
            defaultMode: 'gpt-5.5',
            allowedModes: ['gpt-5.5', 'gpt-5.4'],
            staticModels: [
                { id: 'gpt-5.5', name: 'GPT-5.5' },
                { id: 'gpt-5.4', name: 'GPT-5.4' },
            ],
        })).toEqual([
            'GPT-5.5',
            'GPT-5.4',
        ]);

        expect(buildCatalogModelList({
            defaultMode: 'claude-opus-4-6',
            allowedModes: ['claude-opus-4-6', 'claude-sonnet-4-6'],
            staticModels: [
                { id: 'claude-opus-4-6', name: 'Opus 4.6' },
                { id: 'claude-sonnet-4-6', name: 'Sonnet 4.6' },
            ],
        })).toEqual([
            'Opus 4.6',
            'Sonnet 4.6',
        ]);

        expect(buildCatalogModelList({ defaultMode: 'gpt-5.5', allowedModes: ['gpt-5.5', 'gpt-5.4'] })).toEqual([
            'gpt-5.5',
            'gpt-5.4',
        ]);

        expect(buildCatalogModelList({ defaultMode: 'default', allowedModes: ['default'] })).toEqual(['default']);
    });
});
