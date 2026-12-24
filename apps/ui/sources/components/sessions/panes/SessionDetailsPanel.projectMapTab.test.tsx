import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

import { createSessionFileDetailsTab, createSessionProjectMapDetailsTab } from './details/sessionDetailsTabBuilders';
import { installSessionDetailsPanelCommonModuleMocks } from './sessionDetailsPanelTestHelpers';

installSessionDetailsPanelCommonModuleMocks({
    storage: async () => {
        const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
        return createStorageModuleStub({ useLocalSetting: () => null, useLocalSettingMutable: () => [false, vi.fn()] });
    },
});
vi.mock('@/components/projectMap/SessionProjectMapView', () => ({
    SessionProjectMapView: (props: object) => React.createElement('SessionProjectMapView', props),
}));
vi.mock('@/components/sessions/files/views/SessionFileDetailsView', () => ({
    SessionFileDetailsView: () => React.createElement('SessionFileDetailsView'),
}));

let details: { isOpen: boolean; activeTabKey: string; tabs: readonly object[] };
vi.mock('@/components/appShell/panes/hooks/useAppPaneScope', () => ({
    useAppPaneScope: () => ({ setActiveDetailsTab: vi.fn(), scopeState: { details } }),
}));

const { SessionDetailsPanel } = await import('./SessionDetailsPanel');

afterEach(() => standardCleanup());

describe('the project map in the details pane', () => {
    it('is the one of the session, and knows whether it is the tab in front', async () => {
        const map = { ...createSessionProjectMapDetailsTab(), isPinned: true, isPreview: false };
        const file = { ...createSessionFileDetailsTab('README.md'), isPinned: true, isPreview: false };
        const panel = <SessionDetailsPanel sessionId="s1" scopeId="session:s1" />;

        details = { isOpen: true, activeTabKey: map.key, tabs: [map, file] };
        const front = await renderScreen(panel);
        await vi.waitFor(() => expect(front.findAllByType('SessionProjectMapView').map((view) => view.props)).toEqual([
            { sessionId: 's1', isActive: true },
        ]));

        details = { ...details, activeTabKey: file.key };
        const behind = await renderScreen(panel);
        await vi.waitFor(() => expect(behind.findAllByType('SessionProjectMapView').map((view) => view.props)).toEqual([
            { sessionId: 's1', isActive: false },
        ]));
    });
});
