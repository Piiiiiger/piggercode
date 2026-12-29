import { View } from 'react-native';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';

import { renderDropdownItemIcon } from '@/components/settings/pickers/renderDropdownItemIcon';
import type { DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { type ModelOption } from '@/sync/domains/models/modelOptions';
import { t } from '@/text';

export const REFRESH_MODELS_DROPDOWN_ITEM_ID = '__refresh_models__';

export function getModelDropdownMenuItems(params: {
    modelOptions: readonly ModelOption[];
    iconColor: string;
    iconSize?: number;
    probe?: Readonly<{ phase: 'idle' | 'loading' | 'refreshing'; onRefresh?: () => void }>;
}): readonly DropdownMenuItem[] {
    const iconSize = params.iconSize ?? 22;
    const base = params.modelOptions.map((opt) => ({
        id: opt.value,
        title: opt.label,
        subtitle: opt.description,
        icon: renderDropdownItemIcon({
            name: 'stack-simple',
            color: params.iconColor,
            size: iconSize,
        }),
    }));

    if (!params.probe || typeof params.probe.onRefresh !== 'function') return base;

    const phase = params.probe.phase;
    const subtitle =
        phase === 'loading'
            ? t('modelPickerOverlay.loadingModelsA11y')
            : phase === 'refreshing'
                ? t('modelPickerOverlay.refreshingModelsA11y')
                : t('modelPickerOverlay.refreshHint');

    const icon = phase === 'idle'
        ? renderDropdownItemIcon({
            name: 'arrow-clockwise',
            color: params.iconColor,
            size: iconSize,
        })
        : (
            <View style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
                <ActivitySpinner />
            </View>
        );

    return [
        {
            id: REFRESH_MODELS_DROPDOWN_ITEM_ID,
            title: t('modelPickerOverlay.refreshModelsA11y'),
            subtitle,
            icon,
            disabled: phase !== 'idle',
        },
        ...base,
    ];
}
