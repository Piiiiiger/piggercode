import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

import { SessionListHeaderControls } from './SessionListHeaderControls';

vi.mock('@/text', async () => {
    const { installTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return installTextModuleMock({ translate: (key: string) => key })();
});

vi.mock('react-native-unistyles', async () => {
    const { installUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return installUnistylesMock()();
});

vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: (props: React.Attributes & Record<string, unknown>) => React.createElement('DropdownMenu', props),
}));

afterEach(() => {
    standardCleanup();
});

async function renderControls(allKnownTags: string[], selectedTags: string[] = []) {
    const onSelectedTagsChange = vi.fn();
    const screen = await renderScreen(
        <SessionListHeaderControls
            allKnownTags={allKnownTags}
            selectedTags={selectedTags}
            onSelectedTagsChange={onSelectedTagsChange}
            viewMenu={React.createElement('ViewMenu')}
        />,
    );
    return { screen, onSelectedTagsChange, tagMenu: () => screen.findAllByType('DropdownMenu' as never)[0] };
}

describe('SessionListHeaderControls', () => {
    it('offers the tag filter only where sessions have tags, beside the view menu', async () => {
        const without = await renderControls([]);
        expect(without.tagMenu()).toBeUndefined();
        expect(without.screen.findAllByType('ViewMenu' as never)).toHaveLength(1);
        expect((await renderControls(['later'])).tagMenu()).toBeDefined();
    });

    it('adds a tag to the filter and takes it off again', async () => {
        const { onSelectedTagsChange, tagMenu } = await renderControls(['important', 'later'], ['later']);
        const items = tagMenu()!.props.items as Array<{ id: string; title: string }>;
        const select = (title: string) => tagMenu()!.props.onSelect(items.find((item) => item.title === title)!.id);

        select('important');
        expect(onSelectedTagsChange).toHaveBeenCalledWith(['later', 'important']);
        select('later');
        expect(onSelectedTagsChange).toHaveBeenLastCalledWith([]);
    });
});
