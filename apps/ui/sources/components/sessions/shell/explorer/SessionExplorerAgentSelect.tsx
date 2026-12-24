import * as React from 'react';

import type { SessionListViewItem } from '@/sync/domains/state/storage';

import { SessionListAgentPicker } from './SessionListAgentPicker';
import { useSessionListAgentPicker } from './useSessionListAgentPicker';

/**
 * Every session of the list, of all agents. A context, because the select stands in a row of the virtualized list,
 * which keeps its props while the list's own data has not changed.
 */
export const SessionListAgentDataContext = React.createContext<ReadonlyArray<SessionListViewItem> | null>(null);

/** The agent whose sessions the folders show, as a word in the folders' title row. */
export const SessionExplorerAgentSelect = React.memo(function SessionExplorerAgentSelect() {
    const { picker } = useSessionListAgentPicker(React.useContext(SessionListAgentDataContext));
    return picker ? <SessionListAgentPicker look="quiet" {...picker} /> : null;
});
