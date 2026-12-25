import {
  localizeConnectedServiceQuotaMeterLabel,
  type AccountSettings,
  type RequestNotificationLabels,
} from '@piggercode/protocol';

/**
 * The words of push notifications and webhooks. The phone shows a push as it arrives, so its language is
 * chosen here. The app's own texts (`apps/ui/sources/text/translations`) say the same things the same way.
 */
type NotificationLanguage = 'en' | 'zh-Hans';

/** Why the account of a session was switched. */
export type AccountSwitchCause = 'near_limit' | 'limit_reached' | 'sign_in_expired' | 'manual' | 'other';

export type NotificationTexts = Readonly<{
  /** What stands between two sentences. */
  sentenceGap: string;
  defaultSessionTitle: string;
  defaultAgent: string;
  defaultTool: string;
  ready: (agent: string) => string;
  permissionRequest: (agent: string, tool: string) => string;
  userActionRequest: (agent: string, tool: string) => string;
  /** For the details of a request; absent where the shared English labels are used. */
  requestLabels?: RequestNotificationLabels;
  terminalWaitingPermission: (agent: string) => string;
  terminalWaitingQuestion: (agent: string) => string;
  sessionEnded: (agent: string, exitCode: number) => string;
  accountSwitched: Readonly<{
    title: (service: string) => string;
    cause: Readonly<Record<AccountSwitchCause, (service: string) => string>>;
    accounts: (from: string | null, to: string) => string;
    /** What is left of the usage window that limits the account most. */
    usage: (account: 'previous' | 'new', window: string | null, remainingPercent: number) => string;
  }>;
  quotaBlocked: Readonly<{ title: (service: string) => string; body: (service: string) => string }>;
  quotaRecovered: Readonly<{ title: (service: string) => string; body: (service: string) => string }>;
  quotaReset: Readonly<{
    title: (service: string) => string;
    body: (account: string | null, pool: string | null) => string;
  }>;
  signInExpired: Readonly<{ title: (service: string) => string; body: (service: string, account: string) => string }>;
  signInRefreshFailed: Readonly<{ title: (service: string) => string; body: (service: string, account: string) => string }>;
  errorCode: (code: string) => string;
  providerRuntimeError: string;
}>;

const en: NotificationTexts = {
  sentenceGap: ' ',
  defaultSessionTitle: 'Session',
  defaultAgent: 'Agent',
  defaultTool: 'tool',
  ready: (agent) => `${agent} is waiting for your command`,
  permissionRequest: (agent, tool) => `${agent} asks permission to use ${tool}`,
  userActionRequest: (agent, tool) => `${agent} needs your input for ${tool}`,
  terminalWaitingPermission: (agent) => `${agent} is waiting for your approval in the terminal`,
  terminalWaitingQuestion: (agent) => `${agent} is waiting for your answer in the terminal`,
  sessionEnded: (agent, exitCode) => exitCode === 0 ? `${agent} exited` : `${agent} exited with code ${exitCode}`,
  accountSwitched: {
    title: (service) => `${service} account switched`,
    cause: {
      near_limit: (service) =>
        `PiggerCode switched ${service} accounts preventively because the previous account was near the configured soft limit.`,
      limit_reached: (service) => `The provider reported a usage or quota issue, so PiggerCode switched ${service} accounts.`,
      sign_in_expired: (service) => `The ${service} credential stopped working, so PiggerCode switched accounts.`,
      manual: (service) => `The session ${service} account changed.`,
      other: (service) => `PiggerCode switched ${service} accounts.`,
    },
    accounts: (from, to) => `Account changed${from ? ` from ${from}` : ''} to ${to}.`,
    usage: (account, window, percent) =>
      `${account === 'previous' ? 'Previous' : 'New'} account: ${window ? `${window} ` : ''}${percent}% remaining.`,
  },
  quotaBlocked: {
    title: (service) => `${service} quota blocked`,
    body: (service) => `Waiting for quota availability for ${service}.`,
  },
  quotaRecovered: {
    title: (service) => `${service} quota recovered`,
    body: (service) => `Quota is available again for ${service}.`,
  },
  quotaReset: {
    title: (service) => `${service} reset credit used`,
    body: (account, pool) =>
      `PiggerCode automatically used a reset credit for ${account ?? 'selected account'} in pool ${pool ?? 'account pool'}.`,
  },
  signInExpired: {
    title: (service) => `${service} account needs reconnect`,
    body: (service, account) => `${service} account ${account} needs to be reconnected before PiggerCode can use it again.`,
  },
  signInRefreshFailed: {
    title: (service) => `${service} account refresh failed`,
    body: (service, account) => `${service} account ${account} could not be refreshed. PiggerCode will retry automatically.`,
  },
  errorCode: (code) => `Provider code: ${code}.`,
  providerRuntimeError: 'provider runtime error',
};

function nameWindowInChinese(label: string): string {
  return localizeConnectedServiceQuotaMeterLabel({ meterId: '', label }, (window) => window.kind === 'session'
    ? `${window.hours} 小时`
    : window.kind === 'daily' ? '每天' : '每周');
}

const zhHans: NotificationTexts = {
  sentenceGap: '',
  defaultSessionTitle: '会话',
  defaultAgent: '代理',
  defaultTool: '工具',
  ready: () => '本轮已结束。打开会话继续。',
  permissionRequest: (agent, tool) => `${agent} 请求使用 ${tool}`,
  userActionRequest: (agent, tool) => `${agent} 需要你的输入：${tool}`,
  requestLabels: {
    command: '命令',
    file: '文件',
    selectOne: '单选',
    selectMultiple: '多选',
    customAnswer: '允许自定义回答',
    localMessages: '本地消息',
    remoteMessages: '远程消息',
    labeled: (label, value) => `${label}：${value}`,
  },
  terminalWaitingPermission: (agent) => `${agent} 在终端中等待批准。`,
  terminalWaitingQuestion: (agent) => `${agent} 在终端中等待回答。`,
  sessionEnded: (agent, exitCode) => exitCode === 0 ? `${agent} 已退出。` : `${agent} 已退出（退出码 ${exitCode}）。`,
  accountSwitched: {
    title: (service) => `${service} 账号已切换`,
    cause: {
      near_limit: (service) => `原账号额度即将用完，已自动切换 ${service} 账号。`,
      limit_reached: (service) => `原账号已达到使用限制，已自动切换 ${service} 账号。`,
      sign_in_expired: (service) => `原账号登录已失效，已自动切换 ${service} 账号。`,
      manual: (service) => `此会话的 ${service} 账号已更改。`,
      other: (service) => `已切换 ${service} 账号。`,
    },
    accounts: (from, to) => from ? `由 ${from} 切换为 ${to}。` : `当前账号：${to}。`,
    usage: (account, window, percent) =>
      `${account === 'previous' ? '原' : '新'}账号：${window ? `${nameWindowInChinese(window)} · ` : ''}剩余 ${percent}%。`,
  },
  quotaBlocked: {
    title: (service) => `${service} 额度已用完`,
    body: (service) => `正在等待 ${service} 额度恢复。`,
  },
  quotaRecovered: {
    title: (service) => `${service} 额度已恢复`,
    body: (service) => `${service} 额度已恢复，可以继续使用。`,
  },
  quotaReset: {
    title: (service) => `已使用 ${service} 重置次数`,
    body: (account, pool) => `已为${pool ? `账号池 ${pool} 中的` : ''}${account ? `账号 ${account} ` : '所选账号'}自动使用一次重置。`,
  },
  signInExpired: {
    title: (service) => `${service} 账号需要重新登录`,
    body: (service, account) => `${service} 账号 ${account} 的登录已失效，请重新登录。`,
  },
  signInRefreshFailed: {
    title: (service) => `${service} 账号刷新失败`,
    body: (service, account) => `无法刷新 ${service} 账号 ${account} 的登录信息，将自动重试。`,
  },
  errorCode: (code) => `错误代码：${code}。`,
  providerRuntimeError: '提供商运行错误',
};

const TEXTS: Readonly<Record<NotificationLanguage, NotificationTexts>> = { en, 'zh-Hans': zhHans };

function readLanguage(value: unknown): NotificationLanguage | null {
  // `zh` is what older apps called the one Chinese there is.
  if (value === 'zh' || value === 'zh-Hans') return 'zh-Hans';
  return value === 'en' ? 'en' : null;
}

/**
 * The account's language when one is chosen in the app; otherwise ("follow the device") the language of the
 * phone that last registered for pushes, which writes it to `pushDeviceLanguage`; otherwise English.
 */
export function resolveNotificationTexts(settings: AccountSettings | null | undefined): NotificationTexts {
  return TEXTS[readLanguage(settings?.preferredLanguage) ?? readLanguage(settings?.pushDeviceLanguage) ?? 'en'];
}
