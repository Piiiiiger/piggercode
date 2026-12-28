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

/** The two parts of the review page: the code changes, and what other models say about the plan. */
export type SessionReviewSection = 'changes' | 'models';

// An entry of its own beside the changes page's: that page writes its entry whole, also as it leaves the screen.
const SESSION_REVIEW_SECTION_STATE_KEY = 'scmReview:section';

export function getSessionReviewSection(pane: Pick<AppPaneScopeApi, 'scopeState'>): SessionReviewSection {
    return pane.scopeState?.details.tabState[SESSION_REVIEW_SECTION_STATE_KEY] === 'models' ? 'models' : 'changes';
}

export function selectSessionReviewSection(pane: Pick<AppPaneScopeApi, 'setDetailsTabState'>, section: SessionReviewSection) {
    pane.setDetailsTabState(SESSION_REVIEW_SECTION_STATE_KEY, section);
}

/** Without a section it opens at the part that was open last. */
export function openSessionReview(pane: Pick<AppPaneScopeApi, 'openDetailsTab' | 'setDetailsTabState'>, section?: SessionReviewSection) {
    if (section) selectSessionReviewSection(pane, section);
    pane.openDetailsTab(createSessionScmReviewDetailsTab(), { intent: 'pinned' });
}

export function toggleSessionReview(pane: DetailsToggle) {
    toggleDetailsTab(pane, createSessionScmReviewDetailsTab());
}

export function toggleSessionProjectMap(pane: DetailsToggle) {
    toggleDetailsTab(pane, createSessionProjectMapDetailsTab());
}
