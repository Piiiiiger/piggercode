import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildAcpConfigOptionOverridesV1 } from '@piggercode/protocol';
import type { AgentBackend, AgentMessageHandler } from '@/agent/core/AgentBackend';
import { createExecutionRunBackend } from '@/agent/executionRuns/runtime/createExecutionRunBackend';
import { runEphemeralExecutionRunTextPrompt } from '@/agent/executionRuns/runtime/runEphemeralExecutionRunTextPrompt';
import { getExecutionRunBackendDescriptor } from '@/agent/executionRuns/registry/executionRunBackendRegistry';

const QUOTA_NOTICE = '⚠ Individual quota reached. Contact your administrator to enable overages. Resets in 3h12m0s.';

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
        `const quotaNotice = ${JSON.stringify(QUOTA_NOTICE)};`,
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
        '    const answer = { ANSWER_QUOTA: "\\n" + quotaNotice + "\\n", QUOTE_QUOTA: "The log says:\\n" + quotaNotice }[msg.params.prompt[0].text];',
        '    if (answer) {',
        '      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "agy-conv-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: answer } } } }) + "\\n");',
        '      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } }) + "\\n");',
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

      // Over ACP agy 1.6.3 gives the refusal as the turn's answer, with no error.
      const ask = (prompt: string) => runEphemeralExecutionRunTextPrompt({
        cwd: workspaceRoot,
        sessionId: 'sess-agy-3',
        backendId: 'agy',
        permissionMode: 'read-only',
        intent: 'audit',
        prompt,
      });
      await expect(ask('ANSWER_QUOTA')).rejects.toThrow(/usage_limit/i);
      expect(await ask('QUOTE_QUOTA')).toContain(QUOTA_NOTICE);
    } finally {
      if (prevOverride === undefined) delete process.env.PIGGERCODE_AGY_PATH;
      else process.env.PIGGERCODE_AGY_PATH = prevOverride;
    }
  });

  it('materializes a fail-closed PreToolUse hook in isolatedCwd when sharedFolderReadOnly is enabled and removes it when disabled', async () => {
    const descriptor = getExecutionRunBackendDescriptor('agy');
    expect(descriptor).not.toBeNull();

    const fakeAgyBin = join(tempDir, 'fake-agy-sf');
    writeFileSync(fakeAgyBin, '#!/bin/sh\nexit 0\n', { encoding: 'utf8', mode: 0o755 });
    const isolatedSettingsPath = join(tempDir, 'isolated-agy-sf-cwd');
    const { mkdirSync } = require('node:fs') as typeof import('node:fs');
    mkdirSync(isolatedSettingsPath, { recursive: true });

    const prevOverride = process.env.PIGGERCODE_AGY_PATH;
    process.env.PIGGERCODE_AGY_PATH = fakeAgyBin;
    try {
      const sfBackend = descriptor!.factory({
        cwd: workspaceRoot,
        backendId: 'agy',
        permissionMode: 'read-only',
        sharedFolderReadOnly: true,
        permissionHandler: {
          handleToolCall: async () => ({ decision: 'denied' }),
        },
        isolation: {
          settingsPath: isolatedSettingsPath,
        },
      });

      const hooksJsonPath = join(isolatedSettingsPath, '.agents', 'hooks.json');
      expect(existsSync(hooksJsonPath)).toBe(true);
      // Antigravity hooks.json contract: PreToolUse handlers sit in a `matcher` group.
      const parsedHooks = JSON.parse(readFileSync(hooksJsonPath, 'utf8')) as Record<
        string,
        { PreToolUse?: Array<{ matcher?: string; hooks?: Array<{ type?: string; command?: string }> }> }
      >;
      const guardGroup = parsedHooks['piggercode-shared-folder-guard']?.PreToolUse?.[0];
      expect(guardGroup?.matcher).toBe('*');
      expect(guardGroup?.hooks?.[0]?.type).toBe('command');
      const preToolCommand = guardGroup?.hooks?.[0]?.command;
      expect(preToolCommand).toBeTruthy();

      // Input carries `toolCall.name`; output is a top-level `decision`.
      const runGuard = (input: string) =>
        JSON.parse(
          execFileSync('/bin/sh', ['-c', preToolCommand!], {
            cwd: isolatedSettingsPath,
            input,
            encoding: 'utf8',
          }),
        ) as { decision?: string; reason?: string };
      const toolCall = (name: string) =>
        JSON.stringify({ toolCall: { id: 'toolu_1', name, args: {} }, hookEventName: 'PreToolUse' });

      expect(runGuard(toolCall('run_command')).decision).toBe('deny');
      expect(runGuard(toolCall('grep_search')).decision).toBe('deny');
      expect(runGuard(toolCall('find_by_name')).decision).toBe('deny');
      expect(runGuard(toolCall('mcp__piggercode__audit_start')).decision).toBe('deny');
      expect(runGuard('not json').decision).toBe('deny');
      expect(runGuard(toolCall('read_file')).decision).toBe('allow');
      expect(runGuard(toolCall('list_dir')).decision).toBe('allow');

      await sfBackend.dispose();

      // Rebuilding against the same settingsPath without sharedFolderReadOnly removes the guard hook cleanly
      const localBackend = descriptor!.factory({
        cwd: workspaceRoot,
        backendId: 'agy',
        permissionMode: 'read-only',
        sharedFolderReadOnly: false,
        permissionHandler: {
          handleToolCall: async () => ({ decision: 'denied' }),
        },
        isolation: {
          settingsPath: isolatedSettingsPath,
        },
      });
      expect(existsSync(hooksJsonPath)).toBe(false);
      await localBackend.dispose();
    } finally {
      if (prevOverride === undefined) delete process.env.PIGGERCODE_AGY_PATH;
      else process.env.PIGGERCODE_AGY_PATH = prevOverride;
    }
  });

  // Fake agy over ACP for the shared-folder guard tests. It records each process start ("main" when started with
  // --add-dir, so the shared folder is in its workspace, otherwise "probe"), each model and mode switch, and each
  // prompt, which makes one read_file call. When `loadsHooks` is set, the call first runs the PreToolUse commands from
  // <cwd>/.agents/hooks.json with agy's hook input, as agy does when it loads the file. With `answer` a prompt gets
  // only that text back.
  const writeFakeAgy = (name: string, loadsHooks: boolean, answer: string | null = null): { bin: string; record: string } => {
    const script = join(tempDir, `${name}.mjs`);
    const record = join(tempDir, `${name}.record`);
    writeFileSync(
      script,
      [
        "import readline from 'node:readline';",
        "import { execFileSync } from 'node:child_process';",
        "import { appendFileSync, readFileSync } from 'node:fs';",
        `const record = ${JSON.stringify(record)};`,
        'const role = process.argv.some((arg) => arg.startsWith("--add-dir=")) ? "main" : "probe";',
        'appendFileSync(record, "start " + role + "\\n");',
        'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });',
        'const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");',
        'rl.on("line", (line) => {',
        '  if (!line.trim()) return;',
        '  const msg = JSON.parse(line);',
        '  if (msg.method === "initialize") {',
        '    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });',
        '  } else if (msg.method === "session/new") {',
        '    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "agy-sf-" + role } });',
        '  } else if (msg.method === "session/set_model" || msg.method === "session/set_mode") {',
        '    appendFileSync(record, (msg.method === "session/set_model" ? "model " + role + " " + msg.params.modelId : "mode " + role + " " + msg.params.modeId) + "\\n");',
        '    send({ jsonrpc: "2.0", id: msg.id, result: {} });',
        '  } else if (msg.method === "session/prompt") {',
        `    const answer = ${JSON.stringify(answer)};`,
        '    if (answer !== null) {',
        '      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: answer } } } });',
        '      send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });',
        '      return;',
        '    }',
        `    if (${loadsHooks ? 'true' : 'false'}) {`,
        '      const hooks = JSON.parse(readFileSync(".agents/hooks.json", "utf8"));',
        '      for (const entry of Object.values(hooks)) for (const group of entry.PreToolUse ?? []) for (const hook of group.hooks ?? []) {',
        '        execFileSync("/bin/sh", ["-c", hook.command], { input: JSON.stringify({ toolCall: { id: "toolu_" + role, name: "read_file", args: {} } }) });',
        '      }',
        '    }',
        '    appendFileSync(record, "tool " + role + "\\n");',
        '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "tool_call", toolCallId: "toolu_" + role, status: "in_progress", kind: "read", title: "read_file", rawInput: { Path: "note.txt" } } } });',
        '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "tool_call_update", toolCallId: "toolu_" + role, status: "completed" } } });',
        '    send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });',
        '  } else if (msg.id !== undefined && msg.method) {',
        '    send({ jsonrpc: "2.0", id: msg.id, result: {} });',
        '  }',
        '});',
      ].join('\n'),
      'utf8',
    );
    const bin = join(tempDir, name);
    writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { encoding: 'utf8', mode: 0o755 });
    return { bin, record };
  };

  const withFakeAgy = async (fakeAgyBin: string, run: () => Promise<void>): Promise<void> => {
    const prevOverride = process.env.PIGGERCODE_AGY_PATH;
    process.env.PIGGERCODE_AGY_PATH = fakeAgyBin;
    try {
      await run();
    } finally {
      if (prevOverride === undefined) delete process.env.PIGGERCODE_AGY_PATH;
      else process.env.PIGGERCODE_AGY_PATH = prevOverride;
    }
  };

  const createSharedFolderRun = (modelId?: string): AgentBackend =>
    getExecutionRunBackendDescriptor('agy')!.factory({
      cwd: workspaceRoot,
      backendId: 'agy',
      ...(modelId ? { modelId } : {}),
      permissionMode: 'read-only',
      sharedFolderReadOnly: true,
      permissionHandler: {
        handleToolCall: async () => ({ decision: 'denied' }),
      },
      isolation: {
        settingsPath: mkdtempSync(join(tempDir, 'agy-sf-run-')),
      },
    });

  const runSharedFolderTurn = async (open: (backend: AgentBackend) => Promise<string>, modelId?: string): Promise<void> => {
    const backend = createSharedFolderRun(modelId);
    try {
      const sessionId = await open(backend);
      await backend.sendPrompt(sessionId, 'Inspect note.txt');
      await backend.waitForResponseComplete!();
    } finally {
      await backend.dispose();
    }
  };

  it('confirms the guard in an agy process that cannot reach the shared folder, using the run model, before the run starts, and refuses the run when agy ignores hooks.json', async () => {
    const startNew = async (backend: AgentBackend) => (await backend.startSession()).sessionId;

    const guarded = writeFakeAgy('fake-agy-loads-hooks', true);
    await withFakeAgy(guarded.bin, () => runSharedFolderTurn(startNew, 'gemini-4-neon-high'));
    expect(readFileSync(guarded.record, 'utf8')).toBe(
      'start probe\nmodel probe gemini-4-neon-high\nmode probe plan\ntool probe\n'
        + 'start main\nmode main plan\nmodel main gemini-4-neon-high\ntool main\n',
    );

    const unguarded = writeFakeAgy('fake-agy-ignores-hooks', false);
    await expect(withFakeAgy(unguarded.bin, () => runSharedFolderTurn(startNew))).rejects.toThrow(/shared-folder guard hook/);
    expect(readFileSync(unguarded.record, 'utf8')).toBe('start probe\nmode probe plan\ntool probe\n');
  });

  it('tells a used-up quota during the guard check from a guard that did not load', async () => {
    const refused = writeFakeAgy('fake-agy-quota', true, `\n${QUOTA_NOTICE}\n`);
    const startNew = async (backend: AgentBackend) => (await backend.startSession()).sessionId;
    await expect(withFakeAgy(refused.bin, () => runSharedFolderTurn(startNew))).rejects.toThrow(/^usage_limit/);
    expect(readFileSync(refused.record, 'utf8')).toBe('start probe\nmode probe plan\n');
  });

  it('confirms the guard the same way before a shared-folder run resumes its agy session', async () => {
    const resume = async (backend: AgentBackend) =>
      (await backend.loadSessionWithReplayCapture!('agy-sf-earlier')).sessionId;

    const guarded = writeFakeAgy('fake-agy-loads-hooks-resume', true);
    await withFakeAgy(guarded.bin, () => runSharedFolderTurn(resume));
    expect(readFileSync(guarded.record, 'utf8')).toBe('start probe\nmode probe plan\ntool probe\nstart main\nmode main plan\ntool main\n');

    const unguarded = writeFakeAgy('fake-agy-ignores-hooks-resume', false);
    await expect(withFakeAgy(unguarded.bin, () => runSharedFolderTurn(resume))).rejects.toThrow(/shared-folder guard hook/);
    expect(readFileSync(unguarded.record, 'utf8')).toBe('start probe\nmode probe plan\ntool probe\n');
  });

  it('starts no agy process for a shared-folder run that was disposed before its guard check', async () => {
    const fake = writeFakeAgy('fake-agy-disposed', true);
    await withFakeAgy(fake.bin, async () => {
      const backend = createSharedFolderRun();
      await backend.dispose();
      await expect(backend.startSession()).rejects.toThrow();
    });
    expect(existsSync(fake.record)).toBe(false);
  });
});
