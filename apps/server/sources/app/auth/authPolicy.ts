import { parseBooleanEnv, parseIntEnv, parseOptionalBooleanEnv } from "@/config/env";
import { resolveAuthProviderInstancesFromEnv } from "@/app/auth/providers/oidc/oidcProviderConfig";
import { db, type TransactionClient } from "@/storage/db";
import { log } from "@/utils/logging/log";

export type AuthOffboardingMode = "per-request-cache";

export type AuthPolicy = Readonly<{
    anonymousSignupEnabled: boolean;
    signupProviders: readonly string[];
    requiredLoginProviders: readonly string[];

    offboarding: Readonly<{
        enabled: boolean;
        strict: boolean;
        intervalSeconds: number;
        mode: AuthOffboardingMode;
    }>;
}>;

function parseCsvList(raw: string | undefined): string[] {
    if (typeof raw !== "string") return [];
    return raw
        .split(/[,\s]+/g)
        .map((s) => s.trim())
        .filter(Boolean);
}

function parseProvidersList(raw: string | undefined): string[] {
    return parseCsvList(raw).map((s) => s.toLowerCase());
}

function hasAnyGitHubOrgAllowlistConfigured(env: NodeJS.ProcessEnv): boolean {
    const raw = (env.AUTH_GITHUB_ALLOWED_ORGS ?? "").toString();
    return raw.trim().length > 0;
}

function hasAnyOidcAllowlistsConfigured(env: NodeJS.ProcessEnv): boolean {
    const result = resolveAuthProviderInstancesFromEnv(env);
    for (const instance of result.instances) {
        if (
            instance.allow.usersAllowlist.length > 0 ||
            instance.allow.emailDomains.length > 0 ||
            instance.allow.groupsAny.length > 0 ||
            instance.allow.groupsAll.length > 0
        ) {
            return true;
        }
    }
    return false;
}

/**
 * Default `AUTH_OFFBOARDING_ENABLED` behavior:
 * - If any provider allowlists are configured, offboarding defaults to enabled.
 * - Operators can always override this with `AUTH_OFFBOARDING_ENABLED`.
 *
 * Offboarding controls the *re-check schedule* for allowlist-based eligibility.
 * When allowlists exist but offboarding is disabled, users may not be revoked
 * promptly when their upstream membership changes.
 */
function hasAnyOffboardingRestrictionsConfigured(env: NodeJS.ProcessEnv): boolean {
    return hasAnyGitHubOrgAllowlistConfigured(env) || hasAnyOidcAllowlistsConfigured(env);
}

/**
 * Whether a new account may be made without an outside login. `AUTH_ANONYMOUS_SIGNUP_ENABLED` left unset means: until
 * the relay has its first account. Whoever makes the account asks in the same transaction, or two who come at the same
 * moment both find a relay without one.
 */
export async function isAnonymousSignupOpen(env: NodeJS.ProcessEnv, client: Pick<TransactionClient, "account">): Promise<boolean> {
    return parseOptionalBooleanEnv(env.AUTH_ANONYMOUS_SIGNUP_ENABLED)
        ?? (await client.account.findFirst({ select: { id: true } })) === null;
}

/**
 * `env` with `AUTH_ANONYMOUS_SIGNUP_ENABLED` spelled out for this moment, for what the relay says about itself. The
 * answer changes with the first account, so it is asked again each time.
 */
export async function withResolvedAnonymousSignup(env: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv> {
    if (parseOptionalBooleanEnv(env.AUTH_ANONYMOUS_SIGNUP_ENABLED) !== null) return env;
    let open = false;
    try {
        open = await isAnonymousSignupOpen(env, db);
    } catch (error) {
        log({ module: "auth", level: "warn" }, `Sign-up stays closed: could not check whether the relay has an account: ${error}`);
    }
    return { ...env, AUTH_ANONYMOUS_SIGNUP_ENABLED: open ? "true" : "false" };
}

export function resolveAuthPolicyFromEnv(env: NodeJS.ProcessEnv): AuthPolicy {
    // Unset is for `withResolvedAnonymousSignup` to answer; without its answer nobody new is let in.
    const anonymousSignupEnabled = parseBooleanEnv(env.AUTH_ANONYMOUS_SIGNUP_ENABLED, false);
    const signupProviders = Object.freeze(parseProvidersList(env.AUTH_SIGNUP_PROVIDERS));
    const requiredLoginProviders = Object.freeze(parseProvidersList(env.AUTH_REQUIRED_LOGIN_PROVIDERS));

    const restrictionsExist = hasAnyOffboardingRestrictionsConfigured(env);
    const defaultOffboardingEnabled = restrictionsExist;
    const offboardingEnabled = parseBooleanEnv(env.AUTH_OFFBOARDING_ENABLED, defaultOffboardingEnabled);
    const offboardingStrict = parseBooleanEnv(env.AUTH_OFFBOARDING_STRICT, false);
    const intervalSeconds = parseIntEnv(env.AUTH_OFFBOARDING_INTERVAL_SECONDS, 86400, { min: 60, max: 86400 });
    const mode: AuthOffboardingMode = "per-request-cache";

    return Object.freeze({
        anonymousSignupEnabled,
        signupProviders,
        requiredLoginProviders,
        offboarding: Object.freeze({
            enabled: offboardingEnabled,
            strict: offboardingStrict,
            intervalSeconds,
            mode,
        }),
    });
}
