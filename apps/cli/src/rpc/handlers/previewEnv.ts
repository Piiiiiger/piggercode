import type { RpcHandlerRegistrar } from '@/api/rpc/types';
import { sanitizeEnvVarRecord } from '@/terminal/runtime/envVarSanitization';
import { RPC_METHODS } from '@piggercode/protocol/rpc';

type PreviewEnvRequest = Readonly<{ keys?: unknown; extraEnv?: unknown }>;

/** The form those apps know for "it is there, and this is not its value". */
type PreviewEnvValue = Readonly<
    | { isSet: true; value: '***'; display: 'redacted' }
    | { isSet: false; value: null; display: 'unset' }
>;

/**
 * Which of the named variables this computer has, never what is in them. An empty one counts as missing: a profile's
 * fallback stands in for both. Only apps up to 0.4.6 ask, before they start a launch profile: without an answer they
 * would start one although a setting that it needs is missing here. Remove it when a new command line no longer has to
 * work with those apps.
 */
export function registerPreviewEnvHandler(rpcHandlerManager: RpcHandlerRegistrar): void {
    rpcHandlerManager.registerHandler(RPC_METHODS.PREVIEW_ENV, async (data: PreviewEnvRequest) => {
        const names = Array.isArray(data?.keys) ? data.keys.filter((key): key is string => typeof key === 'string') : [];
        const variables = new Map(Object.entries({ ...process.env, ...sanitizeEnvVarRecord(data?.extraEnv) }));
        const values = Object.fromEntries(names.map((name): [string, PreviewEnvValue] => {
            const isSet = Boolean(variables.get(name));
            return [name, isSet
                ? { isSet, value: '***', display: 'redacted' }
                : { isSet, value: null, display: 'unset' }];
        }));
        return { policy: 'none', values };
    });
}
