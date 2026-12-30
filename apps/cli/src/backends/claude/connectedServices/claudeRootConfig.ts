import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { resolveHomeDirFromEnvironment } from '@piggercode/cli-common/providers';

import { resolveConfiguredClaudeConfigDir } from '@/backends/claude/utils/resolveConfiguredClaudeConfigDir';
import { resolveClaudeConfigDirOverride } from '@/backends/claude/utils/resolveClaudeConfigDirOverride';
import { writeJsonAtomic } from '@/utils/fs/writeJsonAtomic';

export type ClaudeRootConfigJson = Record<string, unknown>;

function readObject(value: unknown): ClaudeRootConfigJson | null {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    ? value as ClaudeRootConfigJson
    : null;
}

/** Where Claude keeps its root file with this environment: a configured folder first, then the user's home. */
export function resolveClaudeRootConfigPaths(env: NodeJS.ProcessEnv): readonly string[] {
  const configuredDir = resolveClaudeConfigDirOverride(env);
  return [...new Set([
    ...(configuredDir ? [configuredDir] : []),
    resolveHomeDirFromEnvironment(env),
    resolveConfiguredClaudeConfigDir({ env }),
  ].map((dir) => resolve(join(dir, '.claude.json'))))];
}

/** The folders the user has told Claude they trust, as Claude writes them down. */
export function readClaudeTrustedFolders(rootConfig: ClaudeRootConfigJson | null): ReadonlySet<string> {
  return new Set(Object.entries(readObject(rootConfig?.projects) ?? {})
    .filter(([, project]) => readObject(project)?.hasTrustDialogAccepted === true)
    .map(([folder]) => folder));
}

export async function readClaudeRootConfigFile(path: string): Promise<ClaudeRootConfigJson | null> {
  try {
    return readObject(JSON.parse(await readFile(path, 'utf8')));
  } catch {
    return null;
  }
}

export function sanitizeClaudeOauthAccountProjection(value: unknown): ClaudeRootConfigJson | null {
  const oauthAccount = readObject(value);
  if (!oauthAccount) return null;
  const sanitizedEntries = Object.entries(oauthAccount).filter(([key]) => !key.toLowerCase().includes('token'));
  if (sanitizedEntries.length === 0) return null;
  return Object.fromEntries(sanitizedEntries);
}

export function sanitizeClaudeRootConfig(
  rootConfig: ClaudeRootConfigJson,
): ClaudeRootConfigJson {
  const sanitizedOauthAccount = sanitizeClaudeOauthAccountProjection(rootConfig.oauthAccount);
  if (sanitizedOauthAccount) {
    return {
      ...rootConfig,
      oauthAccount: sanitizedOauthAccount,
    };
  }
  if (!Object.prototype.hasOwnProperty.call(rootConfig, 'oauthAccount')) {
    return rootConfig;
  }
  const { oauthAccount: _ignoredOauthAccount, ...rest } = rootConfig;
  return rest;
}

const CLAUDE_ACCOUNT_SCOPED_ROOT_KEYS = [
  'oauthAccount',
  'modelAccessCache',
  'additionalModelOptionsCache',
  'cachedExtraUsageDisabledReason',
] as const;

export function reconcileClaudeAccountScopedRootConfig(params: Readonly<{
  rootConfig: ClaudeRootConfigJson;
  preserveExistingAccountState: boolean;
  providerAccountId: string | null;
  providerEmail: string | null;
  providerOrganizationId?: string | null;
}>): ClaudeRootConfigJson {
  // This owner is invoked only after exact native credential materialization succeeds.
  // Provider onboarding readiness is distinct from workspace trust, which remains unsynthesized.
  const providerReadyRoot = {
    ...params.rootConfig,
    hasCompletedOnboarding: true,
  };
  const existingOrganizationId = readClaudeOauthAccountIdentity(params.rootConfig.oauthAccount).providerOrganizationId;
  const organizationMatches = params.providerOrganizationId === undefined
    || existingOrganizationId === params.providerOrganizationId;
  if (params.preserveExistingAccountState && organizationMatches) return sanitizeClaudeRootConfig(providerReadyRoot);
  const next: ClaudeRootConfigJson = { ...providerReadyRoot };
  for (const key of CLAUDE_ACCOUNT_SCOPED_ROOT_KEYS) delete next[key];
  const oauthAccount = {
    ...(params.providerAccountId ? { accountUuid: params.providerAccountId } : {}),
    ...(params.providerEmail ? { emailAddress: params.providerEmail } : {}),
    ...(params.providerOrganizationId ? { organizationUuid: params.providerOrganizationId } : {}),
  };
  return Object.keys(oauthAccount).length > 0 ? { ...next, oauthAccount } : next;
}

export async function reconcileClaudeAccountScopedRootConfigFile(params: Readonly<{
  path: string;
  preserveExistingAccountState: boolean;
  providerAccountId: string | null;
  providerEmail: string | null;
  providerOrganizationId?: string | null;
}>): Promise<void> {
  const rootConfig = await readClaudeRootConfigFile(params.path) ?? {};
  await writeJsonAtomic(params.path, reconcileClaudeAccountScopedRootConfig({
    rootConfig,
    preserveExistingAccountState: params.preserveExistingAccountState,
    providerAccountId: params.providerAccountId,
    providerEmail: params.providerEmail,
    providerOrganizationId: params.providerOrganizationId,
  }));
}

/** How much of an API key Claude Code writes down when the user has answered whether to use it. */
const CLAUDE_REMEMBERED_API_KEY_LENGTH = 20;

/**
 * The root file of an account with a key: what Claude remembers there stays (trusted folders, allowed tools, history),
 * another login in it goes. As for a subscription the login is settled, so Claude shows no first-run pages; and the
 * key counts as accepted: otherwise Claude asks at the start of a session whether to use it, and "no" would leave the
 * session without a login.
 */
export async function reconcileClaudeKeyAccountRootConfigFile(params: Readonly<{
  path: string;
  /** A key Claude would ask about; null for one it takes unasked, as that of a third-party service. */
  keyToAccept: string | null;
}>): Promise<void> {
  const { oauthAccount: _otherLogin, primaryApiKey: _otherKey, ...rootConfig } = await readClaudeRootConfigFile(params.path) ?? {};
  await writeJsonAtomic(params.path, {
    ...rootConfig,
    hasCompletedOnboarding: true,
    ...(params.keyToAccept === null ? {} : {
      customApiKeyResponses: withAcceptedKey(rootConfig.customApiKeyResponses, params.keyToAccept),
    }),
  });
}

function withAcceptedKey(current: unknown, key: string): Record<string, unknown> {
  const responses = readObject(current) ?? {};
  const rememberedKey = key.slice(-CLAUDE_REMEMBERED_API_KEY_LENGTH);
  const withoutKey = (list: unknown) => (Array.isArray(list) ? list.filter((entry) => entry !== rememberedKey) : []);
  return {
    ...responses,
    approved: [...withoutKey(responses.approved), rememberedKey],
    rejected: withoutKey(responses.rejected),
  };
}

function readNonBlankString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

export function readClaudeOauthAccountIdentity(value: unknown): Readonly<{
  email: string | null;
  accountId: string | null;
  providerOrganizationId: string | null;
}> {
  const oauthAccount = readObject(value);
  if (!oauthAccount) {
    return {
      email: null,
      accountId: null,
      providerOrganizationId: null,
    };
  }
  return {
    email: readNonBlankString(oauthAccount.emailAddress) ?? readNonBlankString(oauthAccount.email),
    accountId: readNonBlankString(oauthAccount.accountUuid)
      ?? readNonBlankString(oauthAccount.id)
      ?? readNonBlankString(oauthAccount.uuid),
    providerOrganizationId: readNonBlankString(oauthAccount.organizationUuid),
  };
}
