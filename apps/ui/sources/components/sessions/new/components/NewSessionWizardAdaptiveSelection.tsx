import * as React from 'react';
import type { View as RNView } from 'react-native';

import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import type { ResolvedAdaptiveSelectionPresentation } from '@/components/ui/selection/AdaptiveSelectionSection';
import type { NewSessionWizardSectionPresentation } from '@/sync/domains/settings/registry/account/accountSessionCreationSettingDefinitions';

export function resolveWizardAdaptivePresentation(
    value: NewSessionWizardSectionPresentation | undefined,
    autoPresentation: ResolvedAdaptiveSelectionPresentation,
): ResolvedAdaptiveSelectionPresentation {
    if (value === 'list') return 'expanded';
    if (value === 'dropdown') return 'compact';
    return autoPresentation;
}

export function NewSessionWizardDropdownSelectionItem(props: Readonly<{
    testID: string;
    title: string;
    subtitle?: string | null;
    icon: React.ReactNode;
    items: readonly DropdownMenuItem[];
    selectedId?: string | null;
    search?: boolean;
    searchPlaceholder?: string;
    boundaryRef: React.RefObject<RNView>;
    onSelect: (id: string) => void;
}>) {
    const [open, setOpen] = React.useState(false);
    return (
        <ItemGroup title="">
            <DropdownMenu
                open={open}
                onOpenChange={setOpen}
                items={props.items}
                selectedId={props.selectedId}
                onSelect={props.onSelect}
                rowKind="item"
                variant="selectable"
                search={props.search}
                searchPlaceholder={props.searchPlaceholder}
                showCategoryTitles={false}
                matchTriggerWidth
                connectToTrigger
                popoverBoundaryRef={props.boundaryRef}
                itemTrigger={{
                    title: props.title,
                    subtitle: props.subtitle ?? undefined,
                    showSelectedDetail: false,
                    showSelectedSubtitle: false,
                    icon: props.icon,
                    itemProps: { testID: props.testID },
                }}
            />
        </ItemGroup>
    );
}
