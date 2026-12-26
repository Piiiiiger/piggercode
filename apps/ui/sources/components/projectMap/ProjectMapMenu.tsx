import * as React from 'react';
import { Platform } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { IconAction } from '@/components/ui/buttons/IconAction';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Modal } from '@/modal';
import { useSettingMutable } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { useProjectMap } from './projectMapContext';

export type ProjectMapMenuProps = Readonly<{
    /** Whether the cards show what the items are for. Not to be chosen where the map is a list. */
    descriptions?: Readonly<{ shown: boolean; onChange: (shown: boolean) => void }>;
    onOpenText: () => void;
}>;

/** What the page can do besides the map itself. */
export function ProjectMapMenu({ descriptions, onOpenText }: ProjectMapMenuProps) {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    // Whether open maps follow their projects: one switch for all maps, on every device.
    const [isUpdating, setIsUpdating] = useSettingMutable('projectMapAutoUpdate');
    const editable = useProjectMap((state) => state.editable);

    const color = theme.colors.text.secondary;
    const tick = <Icon name="check" size={ICON_SIZE.sm} color={theme.colors.accent.blue} />;
    const items: DropdownMenuItem[] = [
        ...(descriptions ? [{
            id: 'descriptions',
            testID: 'project-map-descriptions',
            title: t('projectMap.showDescriptions'),
            icon: <Icon name="eye" size={ICON_SIZE.sm} color={color} />,
            rightElement: descriptions.shown ? tick : undefined,
        }] : []),
        ...(editable ? [{
            id: 'auto-update',
            testID: 'project-map-auto-update',
            title: t('projectMap.update.title'),
            subtitle: t('projectMap.update.hint'),
            icon: <Icon name="arrows-clockwise" size={ICON_SIZE.sm} color={color} />,
            rightElement: isUpdating ? tick : undefined,
        }] : []),
        {
            id: 'text',
            testID: 'project-map-open-text',
            title: t('projectMap.asText'),
            icon: <Icon name="file-text" size={ICON_SIZE.sm} color={color} />,
        },
        {
            id: 'guide',
            testID: 'project-map-guide',
            title: t('projectMap.guide.title'),
            icon: <Icon name="question" size={ICON_SIZE.sm} color={color} />,
        },
    ];
    const select = (id: string) => {
        if (id === 'descriptions') descriptions?.onChange(!descriptions.shown);
        else if (id === 'auto-update') setIsUpdating(!isUpdating);
        else if (id === 'text') onOpenText();
        else {
            const steps = [t('projectMap.guide.look'), t('projectMap.guide.add'), t('projectMap.guide.send')];
            const byMouse = Platform.OS === 'web' && descriptions ? [t('projectMap.guide.zoom'), t('projectMap.guide.keys')] : [];
            Modal.alert(t('projectMap.guide.title'), [...steps, ...byMouse].join('\n'));
        }
    };
    return (
        <DropdownMenu
            open={open}
            onOpenChange={setOpen}
            items={items}
            onSelect={select}
            placement="bottom"
            variant="slim"
            matchTriggerWidth={false}
            maxWidthCap={280}
            popoverPortalWebTarget="body"
            trigger={({ toggle }) => (
                <IconAction testID="project-map-menu" size="sm" hitSlop={8} accessibilityLabel={t('common.moreActions')} onPress={toggle}>
                    <Icon name="dots-three" size={ICON_SIZE.sm} color={color} />
                </IconAction>
            )}
        />
    );
}
