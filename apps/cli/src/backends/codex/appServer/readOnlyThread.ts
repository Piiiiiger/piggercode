import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { resolveConfiguredCodexHome } from '../utils/resolveConfiguredCodexHome';
import { isCodexAppServerInvalidParamsForFieldError, isCodexAppServerMethodNotFoundError } from './appServerCompatibility';
import type { CodexAppServerClient, CodexAppServerRequestOptions } from './client/createCodexAppServerClient';
import { readCodexAppServerActivePermissionProfile } from './permissionProfile';

function readRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function readOnlyPermissionsNotApplied(cause?: unknown): Error {
    const reason = cause instanceof Error ? ` (${cause.message})` : '';
    return new Error(`Codex did not apply the permissions of a read-only run${reason}. Update Codex and try again.`, { cause });
}

/**
 * Starts or reopens the thread of a run that may only look. What the user allows for their own sessions does not
 * count in it, and there is no older way to fall back to: a Codex that does not apply these permissions ends the run.
 */
export async function requestReadOnlyThread(args: Readonly<{
    client: Pick<CodexAppServerClient, 'request'>;
    method: 'thread/start' | 'thread/resume';
    params: Readonly<Record<string, unknown>>;
    options?: CodexAppServerRequestOptions;
    directory: string;
    processEnv: NodeJS.ProcessEnv;
    withoutTools: boolean;
}>): Promise<unknown> {
    // New each time: Codex mixes a profile with one of the same name from the settings of the user.
    const profile = `piggercode-read-only-${randomUUID()}`;
    let response: unknown;
    try {
        const settings = readRecord(readRecord(await args.client.request('config/read', {
            cwd: args.directory,
            includeLayers: false,
        }))?.config);
        if (!settings) throw new Error('Codex did not say which external tools are set up');
        response = await args.client.request(args.method, {
            ...args.params,
            approvalPolicy: 'never',
            permissions: profile,
            config: {
                ...readRecord(args.params.config),
                permissions: {
                    [profile]: {
                        extends: ':read-only',
                        // Unless some file may not be read, Codex runs the commands a user always allows outside its sandbox.
                        filesystem: { [join(resolveConfiguredCodexHome(args.processEnv), 'auth.json')]: 'deny' },
                        network: { enabled: false },
                    },
                },
                // External tools are not held by the sandbox.
                mcp_servers: Object.fromEntries(
                    Object.keys(readRecord(settings.mcp_servers) ?? {}).map((name) => [name, { enabled: false }]),
                ),
                features: {
                    apps: false,
                    plugins: false,
                    // Codex goes on with a goal by itself when the thread is reopened, in a turn that has all tools.
                    ...(args.withoutTools ? { goals: false } : {}),
                },
                ...(args.withoutTools ? { web_search: 'disabled' } : {}),
            },
        }, args.options);
    } catch (error) {
        if (isCodexAppServerMethodNotFoundError(error)
            || isCodexAppServerInvalidParamsForFieldError(error, 'permissions')
            || (error instanceof Error && error.message.includes(profile))) {
            throw readOnlyPermissionsNotApplied(error);
        }
        throw error;
    }
    if (readCodexAppServerActivePermissionProfile(response)?.id !== profile) throw readOnlyPermissionsNotApplied();
    return response;
}
