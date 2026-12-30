/**
 * Main query implementation for Claude Code SDK
 * Handles spawning Claude process and managing message streams
 */

import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { existsSync } from 'node:fs'
import { Stream } from './stream'
import {
    type QueryOptions,
    type QueryPrompt,
    type SDKMessage,
    type SDKControlRequest,
    type ControlRequest,
    type SDKControlResponse,
    type CanCallToolCallback,
    type CanUseToolControlRequest,
    type CanUseToolControlResponse,
    type ControlCancelRequest,
    type PermissionResult,
    AbortError
} from './types'
import { getDefaultClaudeCodePath, getCleanEnv, logDebug, streamToStdin } from './utils'
import type { Writable } from 'node:stream'
import { stripVTControlCharacters } from 'node:util'
import { logger } from '@/ui/logger'
import { createManagedChildProcess } from '@/subprocess/supervision/managedChildProcess'
import { resolveJavaScriptRuntimeExecutable } from '@/runtime/js/resolveJavaScriptRuntimeExecutable'
import { buildMissingJavaScriptRuntimeMessage } from '@/runtime/js/buildMissingJavaScriptRuntimeMessage'
import { prepareClaudeSubprocessEnv } from '@/backends/claude/spawn/buildClaudeSubprocessEnv'
import { resolveWindowsCommandInvocation } from '@piggercode/cli-common/process'
import { resolveExistingManagedJavaScriptRuntimeCommand } from '@piggercode/cli-common/providers'
import { killProcessTree } from '@/agent/runtime/process/killProcessTree'
import { logClaudeRuntimeAuthEnvDiagnostic } from '@/backends/claude/spawn/logClaudeRuntimeAuthEnvDiagnostic'
import { readNonBlankOpaqueIdentifier } from '@/utils/opaqueIdentifiers'

/**
 * Query class manages Claude Code process interaction
 */
export class Query implements AsyncIterableIterator<SDKMessage> {
    /** What ends each request to Claude Code that has no answer yet. */
    private openRequests = new Map<string, (answer: SDKControlResponse['response'] | Error) => void>()
    private outputEnded = false
    private cancelControllers = new Map<string, AbortController>()
    private sdkMessages: AsyncIterableIterator<SDKMessage>
    private inputStream = new Stream<SDKMessage>()
    private canCallTool?: CanCallToolCallback

    constructor(
        private childStdin: Writable | null,
        private childStdout: NodeJS.ReadableStream,
        private processExitPromise: Promise<void>,
        canCallTool?: CanCallToolCallback,
        private disposeProcess?: () => Promise<void>,
    ) {
        this.canCallTool = canCallTool
        this.readMessages()
        this.sdkMessages = this.readSdkMessages()
    }

    /**
     * Set an error on the stream
     */
    setError(error: Error): void {
        this.inputStream.error(error)
    }

    /**
     * AsyncIterableIterator implementation
     */
    next(...args: [] | [undefined]): Promise<IteratorResult<SDKMessage>> {
        return this.sdkMessages.next(...args)
    }

    async return(value?: unknown): Promise<IteratorResult<SDKMessage>> {
        await this.disposeProcess?.()
        if (this.sdkMessages.return) {
            return this.sdkMessages.return(value)
        }
        return Promise.resolve({ done: true, value: undefined })
    }

    throw(e: any): Promise<IteratorResult<SDKMessage>> {
        if (this.sdkMessages.throw) {
            return this.sdkMessages.throw(e)
        }
        return Promise.reject(e)
    }

    [Symbol.asyncIterator](): AsyncIterableIterator<SDKMessage> {
        return this
    }

    /**
     * Read messages from Claude process stdout
     */
    private async readMessages(): Promise<void> {
        const rl = createInterface({ input: this.childStdout })

        try {
            for await (const line of rl) {
                if (line.trim()) {
                    try {
                        const message = JSON.parse(line) as SDKMessage | SDKControlResponse

                        if (message.type === 'control_response') {
                            const { response } = message as SDKControlResponse
                            this.openRequests.get(response.request_id)?.(response)
                            continue
                        } else if (message.type === 'control_request') {
                            await this.handleControlRequest(message as unknown as CanUseToolControlRequest)
                            continue
                        } else if (message.type === 'control_cancel_request') {
                            this.handleControlCancelRequest(message as unknown as ControlCancelRequest)
                            continue
                        }

                        this.inputStream.enqueue(message)
                    } catch (e) {
                        const trimmed = line.trim()
                        if (!trimmed) continue

                        const lower = trimmed.toLowerCase()
                        if (lower.includes('not logged in') || lower.includes('/login')) {
                            throw new Error(
                                `Claude Code is not logged in on this machine. Run "claude auth login" and then restart the session.\n\nClaude output: ${trimmed}`,
                            )
                        }

                        throw new Error(
                            `Claude Code emitted non-JSON output in stream-json mode. This usually means the CLI is not configured correctly for headless use.\n\nClaude output: ${trimmed}`,
                        )
                    }
                }
            }
            this.endOpenRequests()
            await this.processExitPromise
        } catch (error) {
            this.inputStream.error(error as Error)
        } finally {
            this.endOpenRequests()
            this.inputStream.done()
            this.cleanupControllers()
            rl.close()
        }
    }

    /**
     * Async generator for SDK messages
     */
    private async *readSdkMessages(): AsyncIterableIterator<SDKMessage> {
        for await (const message of this.inputStream) {
            yield message
        }
    }

    /**
     * Send interrupt request to Claude
     */
    async interrupt(): Promise<void> {
        await this.request({ subtype: 'interrupt' })
    }

    /** The settings Claude Code goes by now, with the places they come from (`sources`). */
    async getSettings(signal?: AbortSignal): Promise<unknown> {
        return (await this.request({ subtype: 'get_settings' }, signal)).response
    }

    /** Nothing answers any more once Claude Code's output has ended, though its process may live on. */
    private endOpenRequests(): void {
        this.outputEnded = true
        for (const end of [...this.openRequests.values()]) end(outputEndedError())
    }

    /**
     * Send control request to Claude process
     */
    private request(request: ControlRequest, signal?: AbortSignal): Promise<SDKControlResponse['response']> {
        const { childStdin } = this
        if (!childStdin) {
            return Promise.reject(new Error(`A request (${request.subtype}) requires --input-format stream-json`))
        }
        const cancelled = () => new AbortError(`The request to Claude Code (${request.subtype}) was cancelled`)
        if (signal?.aborted) return Promise.reject(cancelled())
        if (this.outputEnded) return Promise.reject(outputEndedError())
        const requestId = Math.random().toString(36).substring(2, 15)
        const sdkRequest: SDKControlRequest = {
            request_id: requestId,
            type: 'control_request',
            request
        }

        return new Promise((resolve, reject) => {
            const end = (answer: SDKControlResponse['response'] | Error) => {
                this.openRequests.delete(requestId)
                signal?.removeEventListener('abort', onAbort)
                if (answer instanceof Error) reject(answer)
                else if (answer.subtype === 'success') resolve(answer)
                else reject(new Error(answer.error))
            }
            const onAbort = () => end(cancelled())
            this.openRequests.set(requestId, end)
            signal?.addEventListener('abort', onAbort, { once: true })
            childStdin.write(JSON.stringify(sdkRequest) + '\n', (error) => {
                if (error) end(error)
            })
        })
    }

    /**
     * Handle incoming control requests for tool permissions
     * Replicates the exact logic from the SDK's handleControlRequest method
     */
    private async handleControlRequest(request: CanUseToolControlRequest): Promise<void> {
        if (!this.childStdin) {
            logDebug('Cannot handle control request - no stdin available')
            return
        }

        const controller = new AbortController()
        this.cancelControllers.set(request.request_id, controller)

        try {
            const response = await this.processControlRequest(request, controller.signal)
            const controlResponse: CanUseToolControlResponse = {
                type: 'control_response',
                response: {
                    subtype: 'success',
                    request_id: request.request_id,
                    response
                }
            }
            this.childStdin.write(JSON.stringify(controlResponse) + '\n')
        } catch (error) {
            const controlErrorResponse: CanUseToolControlResponse = {
                type: 'control_response',
                response: {
                    subtype: 'error',
                    request_id: request.request_id,
                    error: error instanceof Error ? error.message : String(error)
                }
            }
            this.childStdin.write(JSON.stringify(controlErrorResponse) + '\n')
        } finally {
            this.cancelControllers.delete(request.request_id)
        }
    }

    /**
     * Handle control cancel requests
     * Replicates the exact logic from the SDK's handleControlCancelRequest method
     */
    private handleControlCancelRequest(request: ControlCancelRequest): void {
        const controller = this.cancelControllers.get(request.request_id)
        if (controller) {
            controller.abort()
            this.cancelControllers.delete(request.request_id)
        }
    }

    /**
     * Process control requests based on subtype
     * Replicates the exact logic from the SDK's processControlRequest method
     */
    private async processControlRequest(request: CanUseToolControlRequest, signal: AbortSignal): Promise<PermissionResult> {
        if (request.request.subtype === 'can_use_tool') {
            if (!this.canCallTool) {
                throw new Error('canCallTool callback is not provided.')
            }
            const toolUseId = readNonBlankOpaqueIdentifier(request.request.tool_use_id)
            if (!toolUseId) {
                throw new Error('Cannot apply a permission decision without a canonical tool-use ID')
            }
            return this.canCallTool(request.request.tool_name, request.request.input, {
                signal,
                toolUseId,
            })
        }
        
        throw new Error('Unsupported control request subtype: ' + request.request.subtype)
    }

    /**
     * Cleanup method to abort all pending control requests
     */
    private cleanupControllers(): void {
        for (const [requestId, controller] of this.cancelControllers.entries()) {
            controller.abort()
            this.cancelControllers.delete(requestId)
        }
    }
}

function outputEndedError(): Error {
    return new Error('Claude Code ended before it answered')
}

/** The end of what Claude wrote to stderr. It holds its own reason, such as an option that an old version does not know. */
function lastLines(errorOutput: string): string {
    return stripVTControlCharacters(errorOutput).split('\n').map((line) => line.trim()).filter(Boolean).slice(-3).join(' | ')
}

/**
 * Main query function to interact with Claude Code
 */
export function query(config: {
    prompt: QueryPrompt
    options?: QueryOptions
}): Query {
	    const {
	        prompt,
	        options: {
	            cwd,
	            executable = resolveJavaScriptRuntimeExecutable({
                isBunRuntime: typeof process.versions.bun === 'string',
              }),
	            env,
	            pathToClaudeCodeExecutable = getDefaultClaudeCodePath(env),
	            permissionMode = 'default',
	            forcePermissionMode = false,
	            resume,
	            model,
	            canCallTool,
	            extraArgs,
	            stderr,
	        } = {}
	    } = config

    // Build command arguments
    const args = ['--output-format', 'stream-json', '--verbose']

    if (model) args.push('--model', model)
    if (canCallTool) {
        if (typeof prompt === 'string') {
            throw new Error('canCallTool callback requires --input-format stream-json. Please set prompt as an AsyncIterable.')
        }
        args.push('--permission-prompt-tool', 'stdio')
    }
	    if (resume) args.push('--resume', resume)
	    // Omit `--permission-mode default` so the Claude CLI honors the user's
	    // `permissions.defaultMode` from `.claude/settings.json` (user/project/local).
	    // Any non-'default' mode still wins, overriding settings.json as before.
	    if (permissionMode && (forcePermissionMode || permissionMode !== 'default')) {
	        args.push('--permission-mode', permissionMode)
	    }

	    if (Array.isArray(extraArgs) && extraArgs.length > 0) {
	        // Forward raw args before the prompt/positional payload is appended.
	        args.push(...extraArgs);
	    }

	    // Handle prompt input
	    if (typeof prompt === 'string') {
	        args.push('--print', prompt.trim())
	    } else {
        args.push('--input-format', 'stream-json')
    }

    // Determine how to spawn Claude Code
    // - If it's a .js/.cjs file → spawn the resolved JS runtime with [path, ...args]
    // - If it's just 'claude' command → resolve + wrap on Windows (PATHEXT .cmd/.bat)
    // - If it's a full path to binary → spawn(path, args)
    const isJsFile = pathToClaudeCodeExecutable.endsWith('.js') || pathToClaudeCodeExecutable.endsWith('.cjs')
    const isCommandOnly = pathToClaudeCodeExecutable === 'claude'
    const isBunRuntime = typeof process.versions.bun === 'string'
    const resolvedExecutable =
      executable === 'node'
        ? isBunRuntime
          ? resolveExistingManagedJavaScriptRuntimeCommand(process.env)
          : resolveJavaScriptRuntimeExecutable({ isBunRuntime })
        : executable

    // Validate executable path (skip for command-only mode)
    if (!isCommandOnly && !existsSync(pathToClaudeCodeExecutable)) {
        throw new ReferenceError(`Claude Code executable not found at ${pathToClaudeCodeExecutable}. Is options.pathToClaudeCodeExecutable set?`)
    }

    // Fail closed if no JavaScript runtime is available (binary-safe runtime contract)
    if (isJsFile && !resolvedExecutable) {
        throw new ReferenceError(buildMissingJavaScriptRuntimeMessage('Claude Code'))
    }

    const spawnCommand = isJsFile ? resolvedExecutable! : pathToClaudeCodeExecutable
    const spawnArgs = isJsFile
        ? [pathToClaudeCodeExecutable, ...args]
        : args

    // Spawn Claude Code process
    // Use clean env for global claude to avoid local node_modules/.bin taking precedence
    const processEnv = env ?? process.env
    const spawnEnv = prepareClaudeSubprocessEnv({
        baseEnv: isCommandOnly ? getCleanEnv(processEnv) : processEnv,
        // Only a caller names an entry point: one that is in this process's own environment is of the Claude around it.
        envOverlay: { CLAUDE_CODE_ENTRYPOINT: env?.CLAUDE_CODE_ENTRYPOINT },
    })
    logClaudeRuntimeAuthEnvDiagnostic({
        logPrefix: 'claudeSdkQuery',
        sessionId: null,
        startFrom: resume ?? null,
        runnerEnv: process.env,
        childEnv: spawnEnv,
    });
    logDebug(`Spawning Claude Code process: ${spawnCommand} ${spawnArgs.join(' ')} (using ${isCommandOnly ? 'clean' : 'normal'} env)`)

    const invocation = resolveWindowsCommandInvocation({
        command: spawnCommand,
        args: spawnArgs,
        env: spawnEnv,
    });

    const child = spawn(invocation.command, invocation.args, {
        cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
        signal: config.options?.abort,
        env: spawnEnv,
        windowsHide: true,
        detached: process.platform !== 'win32',
        ...(invocation.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    }) as ChildProcessWithoutNullStreams
    const managedChild = createManagedChildProcess(child)

    // Handle stdin
    let childStdin: Writable | null = null
    if (typeof prompt === 'string') {
        child.stdin.end()
    } else {
        childStdin = child.stdin
    }

    // Always drain stderr to avoid deadlocks when Claude (or wrappers) are chatty.
    // Only print when DEBUG is enabled to keep normal output clean.
    let lastErrorOutput = ''
    child.stderr.on('data', (data) => {
        lastErrorOutput = `${lastErrorOutput}${data}`.slice(-2_000)
        try {
            stderr?.(data.toString())
        } catch {
            // ignore
        }
        if (process.env.DEBUG) {
            console.error('Claude Code stderr:', data.toString())
        }
    })

    // Setup cleanup
    let cleanupStarted = false
    let cleanupPromise: ReturnType<typeof killProcessTree> | null = null
    const cleanup = (): ReturnType<typeof killProcessTree> => {
        if (cleanupPromise) return cleanupPromise
        if (cleanupStarted) return Promise.resolve({ rootObservedAlive: false })
        cleanupStarted = true
        cleanupPromise = killProcessTree(child, { graceMs: 250 })
        return cleanupPromise
    }
    const cleanupInBackground = (): void => {
        void cleanup().catch((error) => {
            logger.infoFile('[claude-sdk-query] Owned provider cleanup failed', error)
        })
    }
    const cleanupOnExit = () => {
        if (cleanupStarted) return
        cleanupStarted = true

        if (!child.pid) return

        if (process.platform === 'win32') {
            try {
                const result = spawnSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' })
                if (!result.error && result.status === 0) return
            } catch {
                // ignore and fall back to a direct child signal
            }

            try {
                child.kill('SIGTERM')
            } catch {
                // ignore
            }
            return
        }

        try {
            process.kill(-child.pid, 'SIGTERM')
        } catch {
            try {
                child.kill('SIGTERM')
            } catch {
                // ignore
            }
        }
    }

    config.options?.abort?.addEventListener('abort', cleanupInBackground)
    const cleanupOnSigterm = () => cleanupInBackground()
    const cleanupOnSigint = () => cleanupInBackground()
    process.on('SIGTERM', cleanupOnSigterm)
    process.on('SIGINT', cleanupOnSigint)
    process.on('exit', cleanupOnExit)

    const processClosedPromise = new Promise<void>((resolve) => {
        child.once('close', resolve)
    })

    // Handle process exit
    const processExitPromise = managedChild.waitForTermination().then(async (event) => {
        await processClosedPromise
        if (config.options?.abort?.aborted) {
            query.setError(new AbortError('Claude Code process aborted by user'))
            return
        }

        if (event.type === 'exited') {
            if (event.code !== 0) {
                const reason = lastLines(lastErrorOutput)
                query.setError(new Error(`Claude Code process exited with code ${event.code}${reason ? `: ${reason}` : ''}`))
            }
            return
        }

        if (event.type === 'signaled') {
            query.setError(new Error(`Claude Code process terminated with signal ${event.signal}`))
            return
        }

        if (event.type === 'spawn_error') {
            query.setError(new Error(`Failed to spawn Claude Code process: ${event.errorMessage}`))
            return
        }
    })

    // Create query instance
    const query = new Query(childStdin, child.stdout, processExitPromise, canCallTool, async () => {
        await cleanup()
        await processClosedPromise
    })

    // Keep the stdin pump inside the Query failure lifecycle. A rejected transport must surface
    // through the returned AsyncIterable instead of becoming an unobserved fire-and-forget task.
    if (typeof prompt !== 'string') {
        void streamToStdin(
            prompt,
            child.stdin,
            config.options?.abort,
        ).catch((error: unknown) => {
            query.setError(error instanceof Error ? error : new Error(String(error)))
            cleanupInBackground()
        })
    }

    // Handle process errors
    child.on('error', (error) => {
        if (config.options?.abort?.aborted) {
            query.setError(new AbortError('Claude Code process aborted by user'))
        } else {
            query.setError(new Error(`Failed to spawn Claude Code process: ${error.message}`))
        }
    })

    // Cleanup on exit
    processExitPromise.finally(() => {
        cleanupInBackground()
        config.options?.abort?.removeEventListener('abort', cleanupInBackground)
        process.off('SIGTERM', cleanupOnSigterm)
        process.off('SIGINT', cleanupOnSigint)
        process.off('exit', cleanupOnExit)
    })

    return query
}
