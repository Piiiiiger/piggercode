import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { builtInThemeSkin } from '@/dev/testkit/fixtures/themeSkinFixtures';
import { createCapturingFlashListMock } from '@/dev/testkit/mocks/flashList';
import type { SessionListViewItem } from '@/sync/domains/session/listing/sessionListViewData';
import { ThemeSkinContext } from '@/theme/skins/ThemeSkinContext';

import { SessionExplorerEndsProvider, SessionExplorerFrame } from './SessionExplorerFrame';

vi.mock('@/utils/platform/responsive', () => ({ useIsTablet: () => true }));

// The list as the library draws it: a cell is drawn again for its item, not for its place.
const { FlashList } = createCapturingFlashListMock({ memoizeItems: true }).module;
const renderItem = ({ item }: Readonly<{ item: SessionListViewItem }>) => <SessionExplorerFrame item={item} />;

const row = (title: string): SessionListViewItem => ({ type: 'header', headerKind: 'pathFolder', title } as SessionListViewItem);
const TITLE = { type: 'header', headerKind: 'explorer', title: 'Projects' } as SessionListViewItem;

describe('SessionExplorerFrame', () => {
    it('opens the box over the first row and closes it under the last one, also when rows come in before them', async () => {
        const list = (items: SessionListViewItem[]) => (
            <ThemeSkinContext.Provider value={builtInThemeSkin('floatingDark')}>
                <SessionExplorerEndsProvider items={items}>
                    <FlashList data={items} renderItem={renderItem} keyExtractor={(item: { title: string }) => item.title} />
                </SessionExplorerEndsProvider>
            </ThemeSkinContext.Provider>
        );
        const [home, code] = [row('home'), row('code')];
        const screen = await renderScreen(list([TITLE, home, code]));
        const lines = () => screen.root
            .findAll((node) => node.props?.testID === 'session-explorer-frame-row' && typeof node.type === 'string')
            .map((node) => {
                const { borderTopWidth, borderBottomWidth } = Object.assign({}, ...[node.props.style].flat(Infinity).filter(Boolean));
                return [Boolean(borderTopWidth), Boolean(borderBottomWidth)];
            });
        expect(lines()).toEqual([[true, false], [false, true]]);

        await screen.update(list([TITLE, row('apps'), home, row('buff'), code]));
        expect(lines()).toEqual([[true, false], [false, false], [false, false], [false, true]]);
    });
});
