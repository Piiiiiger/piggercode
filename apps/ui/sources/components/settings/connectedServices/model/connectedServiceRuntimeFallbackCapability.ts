import {
    resolveConnectedServiceRuntimeFallbackCapability,
} from '@piggercode/agents';
import type { ConnectedServiceId } from '@piggercode/protocol';

export function resolveConnectedServiceRuntimeGroupCapability(serviceId: ConnectedServiceId) {
    return resolveConnectedServiceRuntimeFallbackCapability(serviceId);
}
