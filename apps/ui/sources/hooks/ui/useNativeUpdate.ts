import { storage } from '@/sync/domains/state/storage';
import { useShallow } from 'zustand/react/shallow';
import type { NativeUpdateStatus } from '@/sync/store/domains/realtime';

export function useNativeUpdateStatus(): NativeUpdateStatus {
    return storage(useShallow((state) => state.nativeUpdateStatus));
}
