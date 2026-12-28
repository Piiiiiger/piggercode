import type { AppPaneScopeApi } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { appPaneReduce, createAppPaneState, type AppPaneAction } from '@/components/appShell/panes/model/appPaneReducer';

export type SessionPaneHarness = Pick<
    AppPaneScopeApi,
    'scopeState' | 'openRight' | 'closeRight' | 'openDetailsTab' | 'setDetailsTabState' | 'closeDetails' | 'closeDetailsTab'
>;

/** A session's panes without a screen: their real state, moved by the calls that move it in the app. */
export function createSessionPaneHarness(): SessionPaneHarness {
    const scopeId = 'session:rail';
    let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'activateScope', scopeId });
    const dispatch = (action: AppPaneAction) => { state = appPaneReduce(state, action); };
    return {
        get scopeState() { return state.scopes[scopeId]; },
        openRight: (options) => dispatch({ type: 'openRight', scopeId, tabId: options?.tabId }),
        closeRight: () => dispatch({ type: 'closeRight', scopeId }),
        openDetailsTab: (tab, options) => dispatch({ type: 'openDetailsTab', scopeId, tab, openAs: options?.intent === 'pinned' ? 'pinned' : 'preview' }),
        setDetailsTabState: (tabKey, nextState) => dispatch({ type: 'setDetailsTabState', scopeId, tabKey, nextState }),
        closeDetails: () => dispatch({ type: 'closeDetails', scopeId }),
        closeDetailsTab: (tabKey) => dispatch({ type: 'closeDetailsTab', scopeId, tabKey }),
    };
}
