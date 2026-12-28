import * as React from 'react';
import { Pressable, View } from 'react-native';

import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { t } from '@/text';

import type { ScmDiffArea } from '@piggercode/protocol';

const DIFF_AREA_LABELS = {
    pending: () => t('files.diffModes.pending'),
    included: () => t('files.diffModes.included'),
    both: () => t('files.diffModes.combined'),
} satisfies Record<ScmDiffArea, () => string>;

export function ChangedFilesReviewDiffAreaSelector(props: Readonly<{
    theme: Readonly<{ colors: { border: { default: string }; surface: { inset: string; base?: string }; text: { primary: string } } }>;
    diffArea: ScmDiffArea;
    availableModes: readonly ScmDiffArea[];
    onChange: (area: ScmDiffArea) => void;
    trailingElement?: React.ReactNode;
    inline?: boolean;
}>) {
    const { theme, diffArea, availableModes, onChange, trailingElement } = props;

    const label = DIFF_AREA_LABELS[diffArea]();
    const [open, setOpen] = React.useState(false);
    const items = React.useMemo(() => availableModes.map((mode) => ({
        id: mode, title: DIFF_AREA_LABELS[mode](), testID: `scm-review-diff-area-${mode}`,
    })), [availableModes]);

    if (availableModes.length <= 1 && trailingElement == null) return null;

    return (
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingHorizontal: props.inline ? 0 : 16, paddingTop: props.inline ? 0 : 12, paddingBottom: props.inline ? 0 : 4 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                {availableModes.length > 1 ? (
                    <DropdownMenu
                        open={open}
                        onOpenChange={setOpen}
                        items={items}
                        selectedId={diffArea}
                        onSelect={(id) => {
                            const mode = availableModes.find((mode) => mode === id);
                            if (mode) onChange(mode);
                        }}
                        search={false}
                        matchTriggerWidth={false}
                        maxWidthCap={220}
                        placement="bottom"
                        popoverAnchorAlign="start"
                        trigger={({ toggle, open: expanded }) => (
                            <Pressable
                                testID="scm-review-diff-area-menu"
                                accessibilityRole="button"
                                accessibilityLabel={label}
                                accessibilityState={{ expanded }}
                                onPress={toggle}
                                style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 6, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base ?? theme.colors.surface.inset }}
                            >
                                <Text numberOfLines={1} style={{ fontSize: 12, color: theme.colors.text.primary, ...Typography.default('semiBold') }}>{label}</Text>
                                <Icon name={expanded ? 'caret-up' : 'caret-down'} size={14} color={theme.colors.text.primary} />
                            </Pressable>
                        )}
                    />
                ) : null}
            </View>
            {trailingElement}
        </View>
    );
}
