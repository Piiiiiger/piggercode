import * as React from 'react';
import { useStore } from 'zustand';

import type { ProjectMapNode } from '@/sync/domains/projectMap/projectMapFile';
import { t } from '@/text';

import type { ProjectMapController, ProjectMapState } from './projectMapController';

const ProjectMapContext = React.createContext<ProjectMapController | null>(null);

export const ProjectMapProvider = ProjectMapContext.Provider;

export function useProjectMapController(): ProjectMapController {
    const controller = React.useContext(ProjectMapContext);
    if (!controller) throw new Error('This belongs inside a project map');
    return controller;
}

/** Part of the open map's state; the component renders again only when that part changes. */
export function useProjectMap<T>(select: (state: ProjectMapState) => T): T {
    return useStore(useProjectMapController().store, select);
}

/** What the project's folder is called, for a map that does not name the project. */
export function useProjectMapFolderName(): string {
    const { folder } = useProjectMapController().target;
    return folder.replace(/\/+$/, '').split('/').pop() || folder;
}

/** What to call an item on the screen: agents like to write names in bold, which the map does not show as such. */
export function projectMapItemTitle(node: ProjectMapNode, ifUnnamed: string = t('projectMap.item.unnamed')): string {
    return (node.name || node.path).replace(/\*\*(.+?)\*\*/g, '$1') || ifUnnamed;
}
