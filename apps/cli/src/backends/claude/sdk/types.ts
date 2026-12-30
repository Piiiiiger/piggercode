/**
 * Type definitions for Claude Code SDK integration
 * Provides type-safe interfaces for all SDK communication
 */

/**
 * SDK message types
 */
export interface SDKMessage {
    type: string
    [key: string]: unknown
}

export interface SDKAssistantMessage extends SDKMessage {
    type: 'assistant'
    parent_tool_use_id?: string | null
    message: {
        role: 'assistant'
        content: Array<{
            type: string
            text?: string
            id?: string
            name?: string
            input?: unknown
            [key: string]: unknown
        }>
    }
}

export interface SDKSystemMessage extends SDKMessage {
    type: 'system'
    subtype: string
    session_id?: string
    model?: string
    cwd?: string
    tools?: string[]
    slash_commands?: string[]
}

export interface SDKResultMessage extends SDKMessage {
    type: 'result'
    subtype: 'success' | 'error_max_turns' | 'error_during_execution'
    result?: string
    num_turns: number
    usage?: {
        input_tokens: number
        output_tokens: number
        cache_read_input_tokens?: number
        cache_creation_input_tokens?: number
    }
    modelUsage?: Record<string, {
        inputTokens?: number
        outputTokens?: number
        cacheReadInputTokens?: number
        cacheCreationInputTokens?: number
        webSearchRequests?: number
        costUSD?: number
        contextWindow?: number
        maxOutputTokens?: number
    }>
    total_cost_usd: number
    duration_ms: number
    duration_api_ms: number
    is_error: boolean
    session_id: string
    /** What began the turn, in newer versions: `task-notification` for one that Claude Code began by itself. */
    origin?: { kind: string }
}

export interface SDKControlResponse extends SDKMessage {
    type: 'control_response'
    response: {
        request_id: string
        subtype: 'success' | 'error'
        /** What was asked for, of a request that asks for something. */
        response?: unknown
        error?: string
    }
}

/**
 * Control request types
 */
export interface ControlRequest {
    subtype: string
}

export interface CanUseToolRequest extends ControlRequest {
    subtype: 'can_use_tool'
    tool_name: string
    input: unknown
    /** Canonical provider key for this tool call; preserve it unchanged for permission ownership. */
    tool_use_id?: string
}

export interface CanUseToolControlRequest {
    type: 'control_request'
    request_id: string
    request: CanUseToolRequest
}

export interface CanUseToolControlResponse {
    type: 'control_response'
    response: {
        subtype: 'success' | 'error'
        request_id: string
        response?: PermissionResult
        error?: string
    }
}

export interface ControlCancelRequest {
    type: 'control_cancel_request'
    request_id: string
}

export interface SDKControlRequest {
    request_id: string
    type: 'control_request'
    request: ControlRequest
}

/**
 * Permission result type for tool calls
 */
export type PermissionResult = {
    behavior: 'allow'
    updatedInput: Record<string, unknown>
    /**
     * Optional permission updates to apply inside the provider runtime.
     * This matches the Claude Agent SDK `updatedPermissions` schema.
     */
    updatedPermissions?: unknown
} | {
    behavior: 'deny'
    message: string
    /**
     * When true, interrupts the current execution after denying the tool call.
     * This matches the Claude Agent SDK permission result schema.
     */
    interrupt?: boolean
}

/**
 * Callback function for tool permission checks
 */
export interface CanCallToolCallback {
    (
        toolName: string,
        input: unknown,
        options: { signal: AbortSignal; toolUseId?: string | null },
    ): Promise<PermissionResult>
}

/**
 * Query options
 */
export interface QueryOptions {
    abort?: AbortSignal
    /** The whole environment of the Claude Code process; without one it is this process's own. */
    env?: NodeJS.ProcessEnv
    /**
     * Raw CLI args to forward to the Claude Code subprocess.
     * Use this for flags that Happier does not model explicitly (for example: `--mcp-config`).
     *
     * Note: callers are responsible for avoiding duplicates with other modeled options.
     */
    extraArgs?: string[]
    cwd?: string
    executable?: string
    pathToClaudeCodeExecutable?: string
    permissionMode?: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan' | 'dontAsk' | 'auto'
    /** Emit even the default mode explicitly so ambient Claude settings cannot change this launch. */
    forcePermissionMode?: boolean
    resume?: string
    model?: string
    canCallTool?: CanCallToolCallback
    /**
     * Callback for stderr output from the Claude Code process.
     * Useful for debugging and structured logging (stderr is always drained).
     */
    stderr?: (data: string) => void
}

/**
 * Query prompt types
 */
export type QueryPrompt = string | AsyncIterable<SDKMessage>

/**
 * Error types
 */
export class AbortError extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'AbortError'
    }
}
