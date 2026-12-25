import type { AccountSettings } from '@piggercode/protocol';
import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import type { AgentRequestKind } from '@/agent/permissions/requestKind';
import { dispatchActivityNotificationAsync } from '@/activity/notifications/dispatchActivityNotification';
import { logger } from '@/ui/logger';

import { shouldSendPermissionRequestPushNotification, shouldSendUserActionRequestPushNotification } from './notificationsPolicy';

export type PermissionRequestPushSender = Readonly<{
  sendToAllDevicesAsync: (title: string, body: string, data: Record<string, unknown>) => Promise<void>;
}>;

export async function sendAgentRequestPushNotificationAsync(params: Readonly<{
  pushSender: PermissionRequestPushSender;
  sessionId: string;
  sessionTitle?: string | null;
  agentDisplayName?: string | null;
  requestId: string;
  toolName: string;
  kind: AgentRequestKind;
  settings: AccountSettings | null;
  settingsSecretsReadKeys?: ReadonlyArray<Uint8Array | null | undefined>;
  toolInput?: unknown;
}>): Promise<boolean> {
  const shouldSend = params.kind === 'user_action'
    ? shouldSendUserActionRequestPushNotification(params.settings)
    : shouldSendPermissionRequestPushNotification(params.settings);
  if (!shouldSend) return false;

  try {
    const result = await dispatchActivityNotificationAsync({
      settings: params.settings,
      settingsSecretsReadKeys: params.settingsSecretsReadKeys,
      expoPushSender: params.pushSender,
      event: {
        topic: params.kind === 'user_action' ? 'user_action_request' : 'permission_request',
        sessionId: params.sessionId,
        sessionTitle: params.sessionTitle,
        agentDisplayName: params.agentDisplayName,
        requestId: params.requestId,
        toolName: params.toolName,
        toolInput: params.toolInput,
      },
    });
    return result.deliveredChannels > 0;
  } catch (error) {
    logger.debug(
      '[permissionRequestPush] Failed to send request push',
      serializeAxiosErrorForLog(error),
    );
    return false;
  }
}
