import type { AppPaneScopeApi } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { createSessionProjectMapDetailsTab, createSessionScmReviewDetailsTab } from './details/sessionDetailsTabBuilders';

export function selectSessionRightTab(pane: Pick<AppPaneScopeApi, 'scopeState' | 'openRight' | 'closeRight' | 'closeDetails'>, tabId: string, rightPaneHiddenByDetails = false) {
    if (rightPaneHiddenByDetails) {
        pane.closeDetails();
        pane.openRight({ tabId });
        return;
    }
    if (pane.scopeState?.right.isOpen && (pane.scopeState.right.activeTabId ?? 'git') === tabId) {
        pane.closeRight();
    } else {
        pane.openRight({ tabId });
    }
}

export function isSessionDetailsTabInFront(pane: Pick<AppPaneScopeApi, 'scopeState'>, tabKey: string): boolean {
    const details = pane.scopeState?.details;
    return details?.isOpen === true && details.activeTabKey === tabKey;
}

type DetailsToggle = Pick<AppPaneScopeApi, 'scopeState' | 'openDetailsTab' | 'closeDetails'>;

function toggleDetailsTab(pane: DetailsToggle, tab: Parameters<AppPaneScopeApi['openDetailsTab']>[0]) {
    if (isSessionDetailsTabInFront(pane, tab.key)) pane.closeDetails();
    else pane.openDetailsTab(tab, { intent: 'pinned' });
}

export function toggleSessionReview(pane: DetailsToggle) {
    toggleDetailsTab(pane, createSessionScmReviewDetailsTab());
}

export function toggleSessionProjectMap(pane: DetailsToggle) {
    toggleDetailsTab(pane, createSessionProjectMapDetailsTab());
}
