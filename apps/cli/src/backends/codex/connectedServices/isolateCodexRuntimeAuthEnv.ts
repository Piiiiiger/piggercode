import { AGENTS_CORE } from '@piggercode/agents';

import {
  findConnectedServiceChildSelection,
  type ConnectedServiceChildSelection,
} from '@/daemon/connectedServices/connectedServiceChildEnvironment';

/**
 * What the environment can say about Codex's login: another login, or where the login goes. An account's login is in
 * the `auth.json` of its Codex home, and some of these go before that file (Codex 0.180.0: `CODEX_ACCESS_TOKEN`) or
 * take what is in it elsewhere (`CODEX_REFRESH_TOKEN_URL_OVERRIDE` gets the refresh token). Network proxies are not
 * among them: they say how to reach the internet, not whose account to use.
 */
export const CODEX_LOGIN_ENV_KEYS = [
  'OPENAI_API_KEY',
  'CODEX_API_KEY',
  'CODEX_ACCESS_TOKEN',
  'OPENAI_FEDERATION_RULE_ID',
  'OPENAI_IDENTITY_TOKEN_FILE',
  'OPENAI_IDENTITY_TOKEN_SOURCE',
  'OPENAI_BASE_URL',
  'OPENAI_API_BASE',
  'CODEX_REFRESH_TOKEN_URL_OVERRIDE',
  'CODEX_REVOKE_TOKEN_URL_OVERRIDE',
  'CODEX_APP_SERVER_CHATGPT_BASE_URL',
] as const;

/** The PiggerCode account a Codex process runs on, as the daemon marked it in the environment. */
export function findCodexAccountSelection(env: NodeJS.ProcessEnv): ConnectedServiceChildSelection | null {
  for (const serviceId of AGENTS_CORE.codex.connectedServices.supportedServiceIds) {
    const selection = findConnectedServiceChildSelection(env, serviceId);
    if (selection) return selection;
  }
  return null;
}

/** The environment without what it says about Codex's login. Windows does not tell the case of a name apart. */
export function withoutCodexLogin(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const login = new Set<string>(CODEX_LOGIN_ENV_KEYS);
  return Object.fromEntries(Object.entries(env).filter(([key]) => !login.has(key.toUpperCase())));
}

/** The one owner of which login a Codex process gets, for every way it is started: on an account, only the account's. */
export function isolateCodexRuntimeAuthEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return findCodexAccountSelection(env) ? withoutCodexLogin(env) : env;
}
