import * as React from 'react';

import { IconAction, type IconActionProps } from '@/components/ui/buttons/IconAction';
import { t } from '@/text';

import { PiggerMark } from './PiggerMark';

/** The pig, which leads home. */
export const SidebarLogoButton = React.memo((props: Pick<IconActionProps, 'size' | 'hitSlop' | 'tooltipPlacement'> & Readonly<{
    onPress: () => void;
    testID?: string;
}>) => (
    <IconAction {...props} accessibilityLabel={t('common.home')}>
        <PiggerMark size={20} />
    </IconAction>
));
