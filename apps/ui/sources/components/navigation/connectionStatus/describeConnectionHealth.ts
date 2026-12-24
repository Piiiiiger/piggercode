import { t } from '@/text';

import type { ConnectionHealth } from './connectionHealthTypes';

/** One short line on whether the server and the user's computers can be reached, for the bars that show it all the time. */
export function describeConnectionHealth(
    health: Pick<ConnectionHealth, 'kind' | 'onlineCount' | 'hasUnknownMachines'>,
): string {
    switch (health.kind) {
        case 'healthy':
            return health.hasUnknownMachines
                ? t('connectionStatus.summary.connected')
                : t('connectionStatus.summary.connectedMachines', { count: health.onlineCount });
        case 'connecting':
        case 'server_restarting':
            return t('connectionStatus.summary.connecting');
        case 'server_unreachable':
            return t('connectionStatus.summary.unreachable');
        case 'server_error':
            return t('connectionStatus.summary.serverError');
        case 'auth_required':
            return t('connectionStatus.summary.signInNeeded');
        case 'no_machine':
            return t('connectionStatus.summary.noMachines');
        case 'machine_offline':
            return t('connectionStatus.summary.machinesOffline');
        case 'machine_not_ready':
            return t('connectionStatus.summary.machinesNotReady');
    }
}
