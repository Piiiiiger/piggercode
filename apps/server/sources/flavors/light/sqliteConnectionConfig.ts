import {
    type PrismaSqliteDatabaseUrlOptions,
    resolveServerLightSqliteDatabaseUrlOptionsFromEnv,
} from '@piggercode/cli-common/firstPartyRuntime';

export function resolveLightSqliteBusyTimeoutMsFromEnv(env: NodeJS.ProcessEnv): number {
    return resolveServerLightSqliteDatabaseUrlOptionsFromEnv(env).busyTimeoutMs ?? 0;
}

export function resolveLightSqliteDatabaseUrlOptionsFromEnv(env: NodeJS.ProcessEnv): PrismaSqliteDatabaseUrlOptions {
    return resolveServerLightSqliteDatabaseUrlOptionsFromEnv(env);
}
