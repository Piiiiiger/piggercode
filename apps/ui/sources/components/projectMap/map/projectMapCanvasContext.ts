import * as React from 'react';
import type { View } from 'react-native';

/**
 * `right`: branches to the right of the project. `both`: on both sides. `stacked`: below one another, for a
 * narrow page.
 */
export type ProjectMapLayout = 'right' | 'both' | 'stacked';

/** What every card of one drawn map shares. */
export type ProjectMapCanvasContextValue = Readonly<{
    stacked: boolean;
    /** Descriptions show only on the selected card. */
    namesOnly: boolean;
    /** The cards on the screen, by item: to scroll to one, focus it, or find the one next to it. */
    cards: Map<string, View>;
}>;

const ProjectMapCanvasContext = React.createContext<ProjectMapCanvasContextValue | null>(null);

export const ProjectMapCanvasProvider = ProjectMapCanvasContext.Provider;

export function useProjectMapCanvas(): ProjectMapCanvasContextValue {
    const value = React.useContext(ProjectMapCanvasContext);
    if (!value) throw new Error('This belongs inside a drawn project map');
    return value;
}
