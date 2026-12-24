import { Platform } from 'react-native';

import type { IconActionProps } from '@/components/ui/buttons/IconAction';

/**
 * Icon buttons in the window's bars and the sidebar's foot: compact beside a mouse, a finger's size on a
 * tablet. They touch each other, so only the room above and below is added for fingers.
 */
export const BAR_ICON_ACTION: Pick<IconActionProps, 'size' | 'hitSlop'> = Platform.OS === 'web'
    ? { size: 'sm' }
    : { size: 'md', hitSlop: { top: 5, bottom: 5 } };

/** The same in a phone's bars. */
export const PHONE_BAR_ICON_ACTION: Pick<IconActionProps, 'size' | 'hitSlop'> = { size: 'lg', hitSlop: { top: 6, bottom: 6 } };
