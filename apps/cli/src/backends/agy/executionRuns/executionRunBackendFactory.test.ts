import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildAcpConfigOptionOverridesV1 } from '@piggercode/protocol';
import type { AgentBackend, AgentMessageHandler } from '@/agent/core/AgentBackend';
import { createExecutionRunBackend } from '@/agent/executionRuns/runtime/createExecutionRunBackend';
import { runEphemeralExecutionRunTextPrompt } from '@/agent/executionRuns/runtime/runEphemeralExecutionRunTextPrompt';
import { getExecutionRunBackendDescriptor } from '@/agent/executionRuns/registry/executionRunBackendRegistry';

describe('U2: runEphemeralExecutionRunTextPrompt enhancements & agy read-only ExecutionRun backend', () => {
  let tempDir: string;
  let workspaceRoot: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'piggercode-u2-'));
    workspaceRoot = join(tempDir, 'workspace');
    const { mkdirSync } = require('node:fs') as typeof import('node:fs');
    mkdirSync(workspaceRoot, { recursive: true });
    writeFileSync(join(workspaceRoot, 'target.ts'), 'export const MAGIC = 42;\n', 'utf8');
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('threads sessionConfigOptionOverrides, connectedServicesEnv/Cleanup, and AbortSignal through runEphemeralExecutionRunTextPrompt', async () => {
    let capturedOverrides: unknown = null;
    let capturedCsEnv: unknown = null;
    let cancelCalledWith: string | null = null;
    let disposedCount = 0;
    let csCleanupCount = 0;

    const abortController = new AbortController();
    const overrides = buildAcpConfigOptionOverridesV1({
      updatedAt: 10,
      overrides: { reasoning_effort: { updatedAt: 10, value: 'high' } },
    });

    const promise = runEphemeralExecutionRunTextPrompt({
      cwd: workspaceRoot,
      sessionId: 'sess-u2',
      backendId: 'codex',
      modelId: 'gpt-6.2-sol',
      sessionConfigOptionOverrides: overrides,
      connectedServicesEnv: { CODEX_HOME: '/tmp/cs-codex-home' },
      connectedServicesCleanup: async () => {
        csCleanupCount += 1;
      },
      permissionMode: 'read-only',
      intent: 'audit',
      prompt: 'Inspect target.ts',
      signal: abortController.signal,
      createBackend: (opts): AgentBackend => {
        capturedOverrides = opts.sessionConfigOptionOverrides;
        capturedCsEnv = opts.connectedServicesEnv;
        return {
          onMessage: (_handler: AgentMessageHandler) => undefined,
          startSession: async () => ({ sessionId: 'acp-sess-99' }),
          sendPrompt: async () => {
            setTimeout(() => abortController.abort(), 15);
          },
          waitForResponseComplete: async () =>
            new Promise<void>(() => {
              // hangs until aborted
            }),
          cancel: async (sessionId: string) => {
            cancelCalledWith = sessionId;
          },
          dispose: async () => {
            disposedCount += 1;
            await opts.connectedServicesCleanup?.();
          },
        };
      },
    });

    await expect(promise).rejects.toThrow(/abort/i);
    expect(capturedOverrides).toEqual(overrides);
    expect(capturedCsEnv).toEqual({ CODEX_HOME: '/tmp/cs-codex-home' });
    expect(cancelCalledWith).toBe('acp-sess-99');
    expect(disposedCount).toBe(1);
    expect(csCleanupCount).toBe(1);
  });

  it('registers agy read-only ExecutionRun backend with isolated cwd, --add-dir=<workspace>, separate login probeEnv, and usage_limit mapping', async () => {
    const descriptor = getExecutionRunBackendDescriptor('agy');
    expect(descriptor).not.toBeNull();

    // Rejects writable permissionMode on agy execution runs (I3)
    expect(() =>
      createExecutionRunBackend({
        cwd: workspaceRoot,
        runId: 'run-writable-reject',
        backendId: 'agy',
        permissionMode: 'yolo',
        start: { intent: 'audit', retentionPolicy: 'ephemeral' },
      }),
    ).toThrow(/read-only/i);

    // Rejects reasoning_effort overrides on agy execution runs (R3)
    expect(() =>
      createExecutionRunBackend({
        cwd: workspaceRoot,
        runId: 'run-effort-reject',
        backendId: 'agy',
        permissionMode: 'read-only',
        sessionConfigOptionOverrides: buildAcpConfigOptionOverridesV1({
          updatedAt: 1,
          overrides: { reasoning_effort: { updatedAt: 1, value: 'high' } },
        }),
        start: { intent: 'audit', retentionPolicy: 'ephemeral' },
      }),
    ).toThrow(/reasoning_effort/i);

    // Verify fake ACP script execution through real AcpBackend + createExecutionRunBackend('agy')
    const separateHome = join(tempDir, 'agy-account-2');
    const { mkdirSync } = require('node:fs') as typeof import('node:fs');
    mkdirSync(separateHome, { recursive: true });

    const fakeAgyScript = join(tempDir, 'fake-agy.mjs');
    writeFileSync(
      fakeAgyScript,
      [
        "import readline from 'node:readline';",
        'const args = process.argv.slice(2);',
        'const cwd = process.cwd();',
        'const home = process.env.HOME;',
        'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });',
        'let currentModel = "default";',
        'let currentMode = "agent";',
        'for await (const line of rl) {',
        '  if (!line.trim()) continue;',
        '  const msg = JSON.parse(line);',
        '  if (msg.method === "initialize") {',
        '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } }) + "\\n");',
        '  } else if (msg.method === "session/new") {',
        '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "agy-conv-1", modes: { currentModeId: "agent", availableModes: [{ id: "agent", name: "Agent" }, { id: "plan", name: "Plan" }] }, models: { currentModelId: "default", availableModels: [{ modelId: "gemini-4-carbon-high", name: "Carbon High" }] } } }) + "\\n");',
        '  } else if (msg.method === "session/set_mode") {',
        '    currentMode = msg.params.modeId;',
        '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }) + "\\n");',
        '  } else if (msg.method === "session/set_model") {',
        '    if (msg.params.modelId === "default") {',
        '      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "Unknown model ID: default" } }) + "\\n");',
        '      continue;',
        '    }',
        '    currentModel = msg.params.modelId;',
        '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }) + "\\n");',
        '  } else if (msg.method === "session/prompt") {',
        '    const promptText = JSON.stringify(msg.params);',
        '    if (promptText.includes("TRIGGER_QUOTA")) {',
        '      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "RESOURCE_EXHAUSTED: Individual quota reached for model" } }) + "\\n");',
        '      continue;',
        '    }',
        '    const payload = JSON.stringify({ args, cwd, home, currentMode, currentModel });',
        '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "agy-conv-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: payload } } } }) + "\\n");',
        '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } }) + "\\n");',
        '  }',
        '}',
      ].join('\n'),
      'utf8',
    );
    const fakeAgyBin = join(tempDir, 'fake-agy');
    writeFileSync(
      fakeAgyBin,
      `#!/bin/sh\nexec "${process.execPath}" "${fakeAgyScript}" "$@"\n`,
      { encoding: 'utf8', mode: 0o755 },
    );

    const prevOverride = process.env.PIGGERCODE_AGY_PATH;
    process.env.PIGGERCODE_AGY_PATH = fakeAgyBin;
    let observedIsolatedCwd = '';
    try {
      const out = await runEphemeralExecutionRunTextPrompt({
        cwd: workspaceRoot,
        sessionId: 'sess-agy-1',
        backendId: 'agy',
        modelId: 'gemini-4-carbon-high',
        connectedServicesEnv: {
          PIGGERCODE_AGY_LOGIN_HOME: separateHome,
        },
        permissionMode: 'read-only',
        intent: 'audit',
        prompt: 'Inspect workspace',
      });

      const parsed = JSON.parse(out) as {
        args: string[];
        cwd: string;
        home: string;
        currentMode: string;
        currentModel: string;
      };
      expect(parsed.args).toEqual([
        'acp',
        '--stdio',
        '--sandbox',
        '--process-per-session',
        `--add-dir=${workspaceRoot}`,
      ]);
      expect(parsed.cwd).not.toBe(workspaceRoot);
      expect(parsed.home).toBe(separateHome);
      expect(parsed.currentMode).toBe('plan');
      expect(parsed.currentModel).toBe('gemini-4-carbon-high');
      observedIsolatedCwd = parsed.cwd;

      // Ephemeral isolation directory must be cleaned up on dispose()
      expect(existsSync(observedIsolatedCwd)).toBe(false);

      // Catalog sentinel modelId="default" must NOT call session/set_model (leaves agy default in charge)
      const defaultModelOut = await runEphemeralExecutionRunTextPrompt({
        cwd: workspaceRoot,
        sessionId: 'sess-agy-default',
        backendId: 'agy',
        modelId: 'default',
        permissionMode: 'read-only',
        intent: 'audit',
        prompt: 'Inspect default model',
      });
      expect(JSON.parse(defaultModelOut).currentModel).toBe('default');

      // Quota exhaustion maps cleanly to usage_limit
      await expect(
        runEphemeralExecutionRunTextPrompt({
          cwd: workspaceRoot,
          sessionId: 'sess-agy-2',
          backendId: 'agy',
          modelId: 'gemini-4-carbon-high',
          permissionMode: 'read-only',
          intent: 'audit',
          prompt: 'TRIGGER_QUOTA',
        }),
      ).rejects.toThrow(/usage_limit/i);
    } finally {
      if (prevOverride === undefined) delete process.env.PIGGERCODE_AGY_PATH;
      else process.env.PIGGERCODE_AGY_PATH = prevOverride;
    }
  });
});
