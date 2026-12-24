import { Platform } from 'react-native';

/** Native touch boxes follow the stricter platform minimum; pointer and iOS layouts remain 44pt. */
export function resolveSessionHeaderActionTargetPx(platformOS: typeof Platform.OS = Platform.OS): number {
    return platformOS === 'android' ? 48 : 44;
}
