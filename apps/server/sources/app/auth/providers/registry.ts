import type { AuthProviderResolver } from "@/app/auth/providers/types";
import { resolveProviderModulesResult } from "@/app/auth/providers/providerModules";

export type { AuthProviderResolver, AuthProviderFeatures } from "@/app/auth/providers/types";

export function resolveAuthProviderRegistryResult(env: NodeJS.ProcessEnv): Readonly<{
    providers: readonly AuthProviderResolver[];
    errors: readonly string[];
}> {
    const result = resolveProviderModulesResult(env);
    return Object.freeze({
        providers: Object.freeze(result.modules.flatMap((m) => (m.auth ? [m.auth] : []))),
        errors: result.errors,
    });
}
