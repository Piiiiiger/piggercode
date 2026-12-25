import { listBuiltInHappierTools } from '@/agent/tools/happierTools/listBuiltInHappierTools';
import { dispatchBuiltInHappierTool } from '@/agent/tools/happierTools/dispatchBuiltInHappierTool';
import type { ActionsSettingsV1 } from '@piggercode/protocol';
import { getEquivalentActionIdForBuiltInTool } from '@/agent/tools/happierTools/actionToolCatalog';
import { projectContextualActionToolInputSchema } from '@/agent/tools/happierTools/contextualActionToolInput';
import { logger } from '@/ui/logger';

const MCP_TOOL_PROGRESS_KEEPALIVE_INTERVAL_MS = 15_000;

type ToolRegistrar = Readonly<{
    registerTool: (name: string, meta: unknown, handler: (args: unknown, extra?: unknown) => Promise<unknown>) => void;
}>;

type DispatchDeps = Parameters<typeof dispatchBuiltInHappierTool>[0]['deps'];

type McpRequestHandlerExtra = Readonly<{
    _meta?: Readonly<{ progressToken?: unknown }>;
    signal?: AbortSignal;
    sendNotification?: (notification: Readonly<{
        method: 'notifications/progress';
        params: Readonly<{ progressToken: string | number; progress: number }>;
    }>) => Promise<void>;
}>;

function startMcpToolProgressKeepalive(extra: unknown): () => void {
    const request = extra && typeof extra === 'object' ? extra as McpRequestHandlerExtra : null;
    const progressToken = request?._meta?.progressToken;
    const sendNotification = request?.sendNotification;
    const signal = request?.signal;
    if (
        (typeof progressToken !== 'string' && typeof progressToken !== 'number')
        || typeof sendNotification !== 'function'
        || signal?.aborted === true
    ) {
        return () => undefined;
    }

    let progress = 0;
    let stopped = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    const stop = () => {
        if (stopped) return;
        stopped = true;
        if (timer) clearInterval(timer);
        signal?.removeEventListener('abort', stop);
    };
    timer = setInterval(() => {
        progress += 1;
        void sendNotification({
            method: 'notifications/progress',
            params: { progressToken, progress },
        }).catch((error) => {
            stop();
            logger.debug('[happierMCP] Failed to send tool progress keepalive', error);
        });
    }, MCP_TOOL_PROGRESS_KEEPALIVE_INTERVAL_MS);
    timer.unref?.();
    signal?.addEventListener('abort', stop, { once: true });
    return stop;
}

export function registerHappierMcpBuiltInTools(
    server: ToolRegistrar,
    params: Readonly<{
        sessionId: string;
        surface: 'mcp';
        actionsSettings?: ActionsSettingsV1 | null;
        deps: DispatchDeps;
        resolveSessionId?: (toolArgs: unknown) => string;
    }>,
): Readonly<{ toolNames: string[] }> {
    const isActionEnabled = params.deps.isActionEnabled ?? (() => true);
    const actionsSettings = params.actionsSettings ?? null;
    const enabledTools = listBuiltInHappierTools({
        surface: params.surface,
        isActionEnabled,
        actionsSettings,
    });

    for (const tool of enabledTools) {
        const actionId = getEquivalentActionIdForBuiltInTool(tool.name);
        const inputSchema = projectContextualActionToolInputSchema({
            actionId,
            inputSchema: tool.inputSchema,
            context: { defaultSessionId: params.sessionId },
        });
        server.registerTool(
            tool.name,
            {
                description: tool.description,
                title: tool.title,
                inputSchema,
                ...(tool.annotations === undefined ? {} : { annotations: tool.annotations }),
            },
            async (args: unknown, extra?: unknown) => {
                const stopProgressKeepalive = startMcpToolProgressKeepalive(extra);
                try {
                    const sessionId = params.resolveSessionId ? params.resolveSessionId(args) : params.sessionId;
                    const result = await dispatchBuiltInHappierTool({
                        toolName: tool.name,
                        args,
                        sessionId,
                        surface: params.surface,
                        actionsSettings,
                        deps: params.deps,
                    });

                    if (result.ok) {
                        return {
                            content: [{ type: 'text' as const, text: JSON.stringify(result.result) }],
                            isError: false as const,
                        };
                    }

                    return {
                        content: [{
                            type: 'text' as const,
                            text: JSON.stringify({
                                errorCode: result.errorCode,
                                error: result.error,
                                ...(result.details === undefined ? {} : { details: result.details }),
                            }),
                        }],
                        isError: true as const,
                    };
                } catch (error) {
                    const errorText = error instanceof Error ? error.message : String(error);
                    let payload = '{"errorCode":"tool_failed","error":"tool_failed"}';
                    try {
                        payload = JSON.stringify({ errorCode: 'tool_failed', error: errorText });
                    } catch {
                        // ignore
                    }
                    return {
                        content: [{ type: 'text' as const, text: payload }],
                        isError: true as const,
                    };
                } finally {
                    stopProgressKeepalive();
                }
            },
        );
    }

    return { toolNames: enabledTools.map((tool) => tool.name) };
}
