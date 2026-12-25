import { summarizeToolInputForNotification } from '@piggercode/protocol';
import { buildReadyNotificationContent, redactBugReportSensitiveText } from '@piggercode/protocol';

import { readSafeOauthProviderErrorCode } from '../../cloud/safeOauthProviderError';
import { resolveConnectedServiceProviderDisplayName } from '../../daemon/connectedServices/descriptors/connectedAccountDescriptors';
import type { ActivityNotificationEvent } from './activityNotificationEvent';
import {
  buildAgentRequestNotificationContent,
} from './buildAgentRequestNotificationContent';
import type { AccountSwitchCause, NotificationTexts } from './notificationTexts';

const RAW_JSON_SECRET_KEY_PATTERN = /(["']?)(access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|api[_-]?key|authorization|openai_api_key|anthropic_api_key)(\1)\s*:\s*(["'])[^"']*\4/gi;
const EMBEDDED_OAUTH_ERROR_CODE_PATTERN = /["'](?:error|code|type)["']\s*:\s*["']([A-Za-z0-9_.:-]{1,120})["']/i;
const MODULE_RESOLUTION_PATTERN = /\b(Cannot find module|MODULE_NOT_FOUND|Require stack:|node_modules)\b/i;

function resolveConnectedServiceDisplayName(serviceId: string, explicit?: string | null): string {
  return resolveConnectedServiceProviderDisplayName(serviceId, explicit);
}

function resolveDisplayText(value: string | null | undefined): string | null {
  const normalized = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  return normalized ? normalized : null;
}

function redactNotificationText(value: string | null | undefined): string | null {
  const normalized = resolveDisplayText(value);
  if (!normalized) return null;
  const redactedJson = normalized.replace(
    RAW_JSON_SECRET_KEY_PATTERN,
    (_match, quote: string, key: string, closingQuote: string, valueQuote: string) =>
      `${quote}${key}${closingQuote}: ${valueQuote}[REDACTED]${valueQuote}`,
  );
  const redacted = redactBugReportSensitiveText(redactedJson).replace(/\s+/g, ' ').trim();
  return redacted || null;
}

function sanitizeProviderDiagnostic(value: string | null | undefined, texts: NotificationTexts): Readonly<{
  data: string | null;
  display: string | null;
}> {
  const normalized = resolveDisplayText(value);
  if (!normalized) return { data: null, display: null };
  const oauthCode = readSafeOauthProviderErrorCode(normalized)
    ?? EMBEDDED_OAUTH_ERROR_CODE_PATTERN.exec(normalized)?.[1]
    ?? null;
  const hasModuleResolution = MODULE_RESOLUTION_PATTERN.test(normalized);
  if (oauthCode || hasModuleResolution) {
    const parts = [
      oauthCode,
      hasModuleResolution ? 'provider_runtime_error' : null,
    ].filter((part): part is string => Boolean(part));
    const data = parts.join(' ');
    return {
      data,
      display: data.replace(/\bprovider_runtime_error\b/g, texts.providerRuntimeError),
    };
  }
  const redacted = redactNotificationText(normalized);
  return { data: redacted, display: redacted };
}

function sanitizeNotificationAction(
  action: Readonly<{ kind: 'open_url'; url: string }> | null | undefined,
): Readonly<{ kind: 'open_url'; url: string }> | null {
  if (!action) return null;
  return {
    kind: action.kind,
    url: redactNotificationText(action.url) ?? '[REDACTED]',
  };
}

function resolveAccountSwitchCause(reason: string): AccountSwitchCause {
  if (reason === 'soft_threshold') return 'near_limit';
  if (reason === 'usage_limit' || reason === 'rate_limit') return 'limit_reached';
  if (reason === 'auth_invalid' || reason === 'auth_expired' || reason === 'refresh_failure' || reason === 'refresh_failed') {
    return 'sign_in_expired';
  }
  return reason === 'manual' ? 'manual' : 'other';
}

function describeUsage(
  account: 'previous' | 'new',
  usage: Readonly<{ label: string | null; remainingPercent: number }> | null | undefined,
  texts: NotificationTexts,
): string | null {
  if (!usage) return null;
  const percent = Math.round(Math.max(0, Math.min(100, usage.remainingPercent)));
  return texts.accountSwitched.usage(account, resolveDisplayText(usage.label), percent);
}

function joinSentences(sentences: ReadonlyArray<string | null>, texts: NotificationTexts): string {
  return sentences.filter((sentence) => sentence !== null).join(texts.sentenceGap);
}

export function buildActivityNotificationContent(
  event: ActivityNotificationEvent,
  options: Readonly<{
    readyIncludeMessageText: boolean;
    requestIncludeMessageText?: boolean;
    texts: NotificationTexts;
  }>,
): Readonly<{
  title: string;
  body: string;
  data: Record<string, unknown>;
  toolDetails?: string | null;
}> {
  const { texts } = options;
  if (event.topic === 'ready') {
    const content = buildReadyNotificationContent({
      sessionTitle: event.sessionTitle,
      defaultTitle: event.waitingForCommandLabel,
      waitingForCommandLabel: event.waitingForCommandLabel,
      fallbackBody: texts.ready(event.waitingForCommandLabel),
      includeMessageText: options.readyIncludeMessageText,
      messageText: event.assistantPreviewText,
    });
    return {
      title: content.title,
      body: content.body,
      data: {
        sessionId: event.sessionId,
      },
    };
  }

  if (event.topic === 'connected_service_account_switch') {
    const serviceDisplayName = resolveConnectedServiceDisplayName(event.serviceId, event.serviceDisplayName);
    const fromProfileLabel = redactNotificationText(event.fromProfileLabel);
    const toProfileLabel = redactNotificationText(event.toProfileLabel);
    const fromProfile = fromProfileLabel ?? event.fromProfileId;
    const toProfile = toProfileLabel ?? event.toProfileId;
    const action = sanitizeNotificationAction(event.action);
    return {
      title: event.sessionTitle ?? texts.accountSwitched.title(serviceDisplayName),
      body: joinSentences([
        texts.accountSwitched.cause[resolveAccountSwitchCause(event.reason)](serviceDisplayName),
        toProfile ? texts.accountSwitched.accounts(fromProfile || null, toProfile) : null,
        describeUsage('previous', event.fromUsage, texts),
        describeUsage('new', event.toUsage, texts),
      ], texts),
      data: {
        topic: event.topic,
        sessionId: event.sessionId,
        serviceId: event.serviceId,
        serviceDisplayName,
        groupId: event.groupId,
        fromProfileId: event.fromProfileId,
        toProfileId: event.toProfileId,
        reason: event.reason,
        limitCategory: event.limitCategory ?? null,
        retryAfterMs: event.retryAfterMs ?? null,
        quotaScope: event.quotaScope ?? null,
        providerLimitId: event.providerLimitId ?? null,
        fromProfileLabel,
        toProfileLabel,
        fromUsagePercent: event.fromUsagePercent ?? null,
        toUsagePercent: event.toUsagePercent ?? null,
        fromUsage: event.fromUsage ?? null,
        toUsage: event.toUsage ?? null,
        action,
      },
    };
  }

  if (event.topic === 'connected_service_quota_blocked' || event.topic === 'connected_service_quota_recovered') {
    const serviceDisplayName = resolveConnectedServiceDisplayName(event.serviceId, event.serviceDisplayName);
    const automaticReset = event.topic === 'connected_service_quota_recovered' && event.recoveryReason === 'automatic_quota_reset';
    const quotaTexts = event.topic === 'connected_service_quota_recovered' ? texts.quotaRecovered : texts.quotaBlocked;
    const action = sanitizeNotificationAction(event.action);
    return {
      title: automaticReset ? texts.quotaReset.title(serviceDisplayName) : event.sessionTitle ?? quotaTexts.title(serviceDisplayName),
      body: automaticReset
        ? texts.quotaReset.body(redactNotificationText(event.profileId), redactNotificationText(event.groupId))
        : quotaTexts.body(serviceDisplayName),
      data: {
        topic: event.topic,
        ...(automaticReset ? { recoveryReason: 'automatic_quota_reset' } : {}),
        sessionId: event.sessionId,
        serviceId: event.serviceId,
        serviceDisplayName,
        issueFingerprint: event.issueFingerprint,
        groupId: event.groupId ?? null,
        profileId: event.profileId ?? null,
        nativeAuth: event.nativeAuth ?? null,
        limitCategory: event.limitCategory ?? null,
        retryAfterMs: event.retryAfterMs ?? null,
        quotaScope: event.quotaScope ?? null,
        providerLimitId: event.providerLimitId ?? null,
        action,
      },
    };
  }

  if (event.topic === 'connected_service_credential_health') {
    const serviceDisplayName = resolveConnectedServiceDisplayName(event.serviceId, event.serviceDisplayName);
    const profileLabel = redactNotificationText(event.profileLabel) ?? event.profileId;
    const providerErrorCode = sanitizeProviderDiagnostic(event.providerErrorCode, texts);
    const reason = sanitizeProviderDiagnostic(event.reason, texts);
    const safeReason = providerErrorCode.display ?? reason.display;
    const signInTexts = event.status === 'reconnect_required' ? texts.signInExpired : texts.signInRefreshFailed;
    const action = sanitizeNotificationAction(event.action);
    return {
      title: event.sessionTitle ?? signInTexts.title(serviceDisplayName),
      body: joinSentences([
        signInTexts.body(serviceDisplayName, profileLabel),
        safeReason ? texts.errorCode(safeReason) : null,
      ], texts),
      data: {
        topic: event.topic,
        sessionId: event.sessionId,
        serviceId: event.serviceId,
        serviceDisplayName,
        profileId: event.profileId,
        profileLabel,
        status: event.status,
        reason: reason.data,
        providerStatus: event.providerStatus ?? null,
        providerErrorCode: providerErrorCode.data,
        action,
      },
    };
  }

  if (event.topic === 'terminal_waiting') {
    // No request id or kind: those would give the phone notification answer buttons, and this
    // prompt can only be answered in the terminal.
    return {
      title: event.sessionTitle ?? event.agentDisplayName,
      body: event.on === 'permission'
        ? texts.terminalWaitingPermission(event.agentDisplayName)
        : texts.terminalWaitingQuestion(event.agentDisplayName),
      data: { sessionId: event.sessionId },
    };
  }

  if (event.topic === 'session_ended') {
    return {
      title: event.sessionTitle ?? event.agentDisplayName,
      body: texts.sessionEnded(event.agentDisplayName, event.exitCode),
      data: { sessionId: event.sessionId },
    };
  }

  if (event.topic === 'permission_request' || event.topic === 'user_action_request') {
    const kind = event.topic === 'user_action_request' ? 'user_action' : 'permission';
    const toolDetails = options.requestIncludeMessageText === false
      ? null
      : summarizeToolInputForNotification(event.toolName, event.toolInput, texts.requestLabels);
    const built = buildAgentRequestNotificationContent({
      kind,
      sessionId: event.sessionId,
      sessionTitle: event.sessionTitle,
      agentDisplayName: event.agentDisplayName,
      requestId: event.requestId,
      toolName: event.toolName,
      toolDetails,
      texts,
    });
    return {
      title: built.title,
      body: built.body,
      data: built.data,
      toolDetails,
    };
  }

  const _exhaustive: never = event;
  return _exhaustive;
}
