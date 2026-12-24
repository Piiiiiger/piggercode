import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { getAgentModelConfig } from '@piggercode/agents';
import { hasNonNullReasoningEffortOverride } from '@piggercode/protocol';
import type { AcpBackend } from '@/agent/acp/AcpBackend';
import { createAcpBackend } from '@/agent/acp/createAcpBackend';
import { AgyReasoningEffortOverrideError } from '@/agent/auditDiscussion/auditModelRouting';
import { shellQuoteSingle } from '@/agent/auditDiscussion/materializeAuditPromptHook';
import type { AgentBackend, SessionId, StartSessionResult } from '@/agent/core/AgentBackend';
import { reconcileModelOutput } from '@/agent/core/reconcileModelOutput';
import { resolveExecutionRunPermissionDecision } from '@/agent/executionRuns/policy/executionRunPermissionDecision';
import type { ExecutionRunBackendFactory } from '@/agent/executionRuns/registry/executionRunBackendTypes';
import { withExecutionRunBackendModelOptions } from '@/agent/executionRuns/runtime/applyExecutionRunBackendModelOptions';
import { DefaultTransport, type StderrContext, type StderrResult } from '@/agent/transport';
import { configuration } from '@/configuration';
import { requireJavaScriptRuntimeExecutable } from '@/runtime/js/requireJavaScriptRuntimeExecutable';
import { resolveJavaScriptRuntimeExecutable } from '@/runtime/js/resolveJavaScriptRuntimeExecutable';
import { requireProviderCliLaunchSpec } from '@/runtime/managedTools/requireProviderCliLaunchSpec';
import { isBun } from '@/utils/runtime';

import { isAgyLimitNotice } from '../nativeTerminal/agyScreen';

export { resolveIsolation } from './agyExecutionRunIsolation';

function isAgyQuotaExhaustedText(text: string): boolean {
  return /RESOURCE_EXHAUSTED|Individual quota reached|quota exceeded|usage[_\s-]?limit/iu.test(text);
}

function normalizeAgyError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  if (isAgyQuotaExhaustedText(message) && !/usage_limit/iu.test(message)) {
    const wrapped = new Error(`usage_limit: ${message}`);
    wrapped.cause = error;
    return wrapped;
  }
  return error instanceof Error ? error : new Error(message);
}

class AgyAcpTransport extends DefaultTransport {
  constructor() {
    super('agy');
  }

  override handleStderr(text: string, context: StderrContext): StderrResult {
    const trimmed = text.trim();
    if (trimmed && isAgyQuotaExhaustedText(trimmed)) {
      return {
        message: {
          type: 'status',
          status: 'error',
          detail: `usage_limit: ${trimmed.slice(0, 400)}`,
        },
      };
    }
    return super.handleStderr(text, context);
  }
}

const AGY_CANDIDATE_READ_TOOLS = [
  'read_file',
  'view_file',
  'view_file_outline',
  'list_dir',
  'read',
  'ls',
  'list',
] as const;

const AGY_SHARED_FOLDER_GUARD_HOOK_NAME = 'piggercode-shared-folder-guard';
const AGY_SHARED_FOLDER_GUARD_SCRIPT = 'piggercode-shared-folder-pre-tool.mjs';
const AGY_SHARED_FOLDER_GUARD_LOG = 'piggercode-shared-folder-guard.log';
const AGY_SHARED_FOLDER_GUARD_PROBE_FILE = 'piggercode-shared-folder-guard-probe.txt';
const AGY_SHARED_FOLDER_GUARD_DENY_REASON =
  'Shared-folder (fuse.sshfs) read-only execution run: shell commands and directory-wide search/find tools are blocked to prevent SSHFS I/O stalls. Inspect cited files directly with read_file or list_dir.';

/**
 * Writes the shared-folder PreToolUse guard in Antigravity's hooks.json contract: a `matcher` group, the tool name
 * from `toolCall.name`, and a top-level `decision`. agy blocks the tool when the hook process fails, and the script
 * denies on any error of its own. While the guard log exists (the startup probe creates it and removes it afterwards),
 * each decision is appended to it, which is how the probe sees that agy loaded the hook.
 */
function writeAgySharedFolderPreToolGuardSync(params: Readonly<{
  isolatedCwd: string;
  permissionMode: string;
  runtimeCommand: string;
}>): void {
  const agentsDir = join(params.isolatedCwd, '.agents');
  mkdirSync(agentsDir, { recursive: true, mode: 0o700 });

  const allowedToolNames = AGY_CANDIDATE_READ_TOOLS.filter(
    (toolName) =>
      resolveExecutionRunPermissionDecision({
        permissionMode: params.permissionMode,
        backendId: 'agy',
        toolName,
        sharedFolderReadOnly: true,
      }) === 'approved_for_session',
  );

  const scriptPath = join(agentsDir, AGY_SHARED_FOLDER_GUARD_SCRIPT);
  const logPath = join(agentsDir, AGY_SHARED_FOLDER_GUARD_LOG);
  const scriptSource = [
    "import { appendFileSync, existsSync, readFileSync } from 'node:fs';",
    'try { process.chdir("/"); } catch {}',
    `const allowed = new Set(${JSON.stringify(allowedToolNames)});`,
    'let toolName = "";',
    'let decision = "deny";',
    'try {',
    '  const parsed = JSON.parse(readFileSync(0, "utf8"));',
    '  toolName = String(parsed?.toolCall?.name ?? "").trim().toLowerCase();',
    '  if (allowed.has(toolName)) decision = "allow";',
    '} catch {}',
    `const log = ${JSON.stringify(logPath)};`,
    'try { if (existsSync(log)) appendFileSync(log, decision + " " + toolName + "\\n"); } catch {}',
    `const output = decision === "allow" ? { decision } : { decision, reason: ${JSON.stringify(AGY_SHARED_FOLDER_GUARD_DENY_REASON)} };`,
    'process.stdout.write(JSON.stringify(output) + "\\n");',
    '',
  ].join('\n');
  writeFileSync(scriptPath, scriptSource, { encoding: 'utf8', mode: 0o600 });

  const hookCommand = `${shellQuoteSingle(params.runtimeCommand)} ${shellQuoteSingle(scriptPath)}`;
  writeFileSync(
    join(agentsDir, 'hooks.json'),
    JSON.stringify(
      {
        [AGY_SHARED_FOLDER_GUARD_HOOK_NAME]: {
          PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: hookCommand }] }],
        },
      },
      null,
      2,
    ),
    { encoding: 'utf8', mode: 0o600 },
  );
}

function removeAgySharedFolderPreToolGuardSync(isolatedCwd: string): void {
  const agentsDir = join(isolatedCwd, '.agents');
  rmSync(join(agentsDir, 'hooks.json'), { force: true });
  rmSync(join(agentsDir, AGY_SHARED_FOLDER_GUARD_SCRIPT), { force: true });
  rmSync(join(agentsDir, AGY_SHARED_FOLDER_GUARD_LOG), { force: true });
  rmSync(join(agentsDir, AGY_SHARED_FOLDER_GUARD_PROBE_FILE), { force: true });
}

function assertAgyReadOnlyPermissionMode(permissionMode: string): void {
  const normalized = String(permissionMode ?? '').trim().toLowerCase();
  if (normalized !== 'read-only' && normalized !== 'read_only' && normalized !== 'plan') {
    throw new Error(
      `Antigravity (agy) execution runs only support read-only permission mode (received "${permissionMode}")`,
    );
  }
}

export const executionRunBackendFactory: ExecutionRunBackendFactory = (opts) => {
  assertAgyReadOnlyPermissionMode(opts.permissionMode);

  if (hasNonNullReasoningEffortOverride(opts.sessionConfigOptionOverrides)) {
    throw new AgyReasoningEffortOverrideError();
  }

  const lookupEnv = {
    ...process.env,
    ...(opts.isolation?.env ?? {}),
  };
  const launch = requireProviderCliLaunchSpec('agy', { processEnv: lookupEnv });

  let fallbackTempCwd: string | null = null;
  const isolatedCwd =
    opts.isolation?.settingsPath && opts.isolation.settingsPath.trim().length > 0
      ? opts.isolation.settingsPath
      : (() => {
          fallbackTempCwd = mkdtempSync(join(tmpdir(), 'pc-agy-er-cwd-'));
          return fallbackTempCwd;
        })();

  let guardMaterialized = false;
  if (opts.sharedFolderReadOnly) {
    const syncRuntime = resolveJavaScriptRuntimeExecutable({
      isBunRuntime: isBun(),
      processEnv: lookupEnv,
    });
    if (syncRuntime) {
      writeAgySharedFolderPreToolGuardSync({
        isolatedCwd,
        permissionMode: opts.permissionMode,
        runtimeCommand: syncRuntime,
      });
      guardMaterialized = true;
    }
  } else {
    removeAgySharedFolderPreToolGuardSync(isolatedCwd);
  }

  const acpArgs = [...launch.args, 'acp', '--stdio', '--sandbox', '--process-per-session'];
  const createAgyAcpBackend = (args: string[]): AcpBackend => {
    const backend = createAcpBackend({
      agentName: 'agy',
      cwd: isolatedCwd,
      command: launch.command,
      args,
      env: opts.isolation?.env
        ? Object.fromEntries(
            Object.entries(opts.isolation.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
          )
        : undefined,
      permissionHandler: opts.permissionHandler,
      transportHandler: new AgyAcpTransport(),
    });

    // A used-up quota is a `usage_limit` error whichever way agy tells it. Over ACP it ends the turn normally (agy
    // 1.6.3), with its notice as the whole answer.
    let answer = { turnText: '', segmentText: '' };
    backend.onMessage((message) => {
      if (message.type === 'model-output') reconcileModelOutput(answer, message);
    });
    const rawSendPrompt = backend.sendPrompt.bind(backend);
    backend.sendPrompt = async (sessionId: SessionId, prompt: string): Promise<void> => {
      answer = { turnText: '', segmentText: '' };
      try {
        await rawSendPrompt(sessionId, prompt);
      } catch (err) {
        throw normalizeAgyError(err);
      }
    };
    const rawWait = backend.waitForResponseComplete.bind(backend);
    backend.waitForResponseComplete = async (timeoutMs?: number | null): Promise<void> => {
      try {
        await rawWait(timeoutMs);
      } catch (err) {
        throw normalizeAgyError(err);
      }
      if (isAgyLimitNotice(answer.turnText)) throw new Error(`usage_limit: ${answer.turnText.trim()}`);
    };
    return backend;
  };
  const acpBackend = createAgyAcpBackend([...acpArgs, `--add-dir=${opts.cwd}`]);

  const normalizedModelId = typeof opts.modelId === 'string' ? opts.modelId.trim() : '';
  const effectiveModelId =
    normalizedModelId && normalizedModelId !== getAgentModelConfig('agy').defaultMode
      ? normalizedModelId
      : undefined;
  const modelOptions = effectiveModelId ? { modelId: effectiveModelId } : {};

  // Switch an ACP session into read-only `plan` mode immediately after `session/new` or `session/load`
  const enterPlanMode = async (backend: AcpBackend, sessionId: SessionId): Promise<void> => {
    const modeState = (backend as unknown as { getSessionModeState?: () => { availableModes?: Array<{ id: string }> } | null })
      .getSessionModeState?.();
    const supportsPlan = !modeState?.availableModes || modeState.availableModes.some((m) => m.id === 'plan');
    if (supportsPlan) {
      await backend.setSessionMode(sessionId, 'plan').catch(() => undefined);
    }
  };

  // agy ignores a hooks.json it does not recognise without any error (2298c670's flat PreToolUse shape did exactly
  // that), and it reports no loaded hooks. So before any agy process has the shared folder in its workspace, an agy
  // process started without it (same binary, account, model, isolated cwd and hooks.json; the cwd is this run's own) is
  // asked to read a local probe file. The run goes on only if the guard approved a tool call during that probe, which
  // shows that agy loaded the hook and that the hook could read agy's tool call; otherwise the run is unavailable.
  let activeProbe: AcpBackend | null = null;
  let disposed = false;
  const confirmSharedFolderGuard = async (): Promise<void> => {
    const runtimeCommand = guardMaterialized
      ? null
      : await requireJavaScriptRuntimeExecutable({
          isBunRuntime: isBun(),
          targetLabel: 'Antigravity shared-folder PreToolUse guard',
          processEnv: lookupEnv,
        });
    // A run disposed before its probe exists starts no agy process and writes nothing more.
    if (disposed) throw new Error('The Antigravity shared-folder run was stopped before its guard check.');
    if (runtimeCommand) {
      writeAgySharedFolderPreToolGuardSync({ isolatedCwd, permissionMode: opts.permissionMode, runtimeCommand });
      guardMaterialized = true;
    }
    const agentsDir = join(isolatedCwd, '.agents');
    const probeFile = join(agentsDir, AGY_SHARED_FOLDER_GUARD_PROBE_FILE);
    const logPath = join(agentsDir, AGY_SHARED_FOLDER_GUARD_LOG);
    writeFileSync(probeFile, 'ok\n', { encoding: 'utf8', mode: 0o600 });
    writeFileSync(logPath, '', { encoding: 'utf8', mode: 0o600 });
    const probeAcp = createAgyAcpBackend(acpArgs);
    activeProbe = probeAcp;
    const probe = withExecutionRunBackendModelOptions(probeAcp, modelOptions);
    let decisions = '';
    try {
      const { sessionId } = await probe.startSession();
      await enterPlanMode(probeAcp, sessionId);
      await probe.sendPrompt(
        sessionId,
        `Use the read_file tool to read the file ${probeFile}, then reply with only the text it contains. Do not use any other tool.`,
      );
      // The run's own bound (none by default; an operator cap when configured), as for the run's turn.
      await probe.waitForResponseComplete?.(configuration.executionRunsBoundedTimeoutMs);
    } finally {
      await probe.dispose().catch(() => undefined);
      activeProbe = null;
      try {
        decisions = readFileSync(logPath, 'utf8');
      } catch {}
      rmSync(logPath, { force: true });
      rmSync(probeFile, { force: true });
    }
    if (!/^allow \S/m.test(decisions)) {
      throw new Error(
        'The PiggerCode shared-folder guard hook did not approve a tool call during the Antigravity startup probe (hooks.json not loaded, the call unreadable, or no tool call made); this shared-folder run is unavailable.',
      );
    }
  };

  // Every entry that starts the run's agy process, a new session or a resumed one (`loadSessionWithReplayCapture`
  // calls `loadSession`), confirms the shared-folder guard first and then switches the session into plan mode.
  const openSession = async (open: () => Promise<StartSessionResult>): Promise<StartSessionResult> => {
    try {
      if (opts.sharedFolderReadOnly) {
        await confirmSharedFolderGuard();
      }
      const started = await open();
      await enterPlanMode(acpBackend, started.sessionId);
      return started;
    } catch (err) {
      throw normalizeAgyError(err);
    }
  };
  const rawStartSession = acpBackend.startSession.bind(acpBackend);
  acpBackend.startSession = (initialPrompt?: string) => openSession(() => rawStartSession(initialPrompt));
  const rawLoadSession = acpBackend.loadSession.bind(acpBackend);
  acpBackend.loadSession = (sessionId: SessionId) => openSession(() => rawLoadSession(sessionId));

  const rawDispose = acpBackend.dispose.bind(acpBackend);
  acpBackend.dispose = async (): Promise<void> => {
    disposed = true;
    try {
      // rawDispose marks the run's backend disposed at once, so a startup probe that is just finishing cannot start the
      // shared-folder process; a probe still running is stopped as well.
      await Promise.all([rawDispose(), activeProbe?.dispose().catch(() => undefined)]);
    } finally {
      if (fallbackTempCwd) {
        await rm(fallbackTempCwd, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  };

  const configured: AgentBackend = withExecutionRunBackendModelOptions(acpBackend, modelOptions);

  return configured;
};
