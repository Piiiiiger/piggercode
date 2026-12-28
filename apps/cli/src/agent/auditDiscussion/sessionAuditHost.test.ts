import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SESSION_AUDIT_DISCUSSION_MODE_METADATA_KEY, SESSION_RPC_METHODS } from '@piggercode/protocol';
import type { Metadata } from '@/api/types';
import { createAgyNativeTerminal } from '@/backends/agy/nativeTerminal/agyNativeTerminal';
import { planClaudeNativeTerminalLaunch } from '@/backends/claude/nativeTerminal/claudeNativeTerminalLaunch';
import { planCodexNativeTerminalLaunch } from '@/backends/codex/nativeTerminal/codexNativeTerminal';
import { cmdSessionAudit } from '@/cli/commands/session/audit/cmdSessionAudit';
import {
  resolveExecutionRunWaitMcpTimeoutGraceMs,
  resolveMcpToolCallRequestTimeoutMs,
} from '@/mcp/mcpToolCallRequestOptions';
import { registerSessionAuditRpcHandlers } from '@/rpc/handlers/auditDiscussion';
import { AuditDiscussionService } from './AuditDiscussionService';
import { AUDIT_BRIEF_WRITING_RULES, buildAuditRound1Prompt, buildAuditRoundFollowUpPrompt } from './auditPrompts';
import { createNativeTerminalAuditHost, seedPromptHookStateForReopenedConversation } from './createNativeTerminalAuditHost';
import { startSessionAuditLocalServer, type SessionAuditLocalServer } from './startSessionAuditLocalServer';
import { createNativeTerminalActivityReporter } from '@/terminal/nativeTerminal/nativeTerminalActivityReporter';

describe('U3: Terminal Host Integration, /mcp/<childEpoch>/<token> Fence, MCP/CLI Tools & Hooks', () => {
  let tempDir: string;
  let workspaceRoot: string;
  const activeServers: SessionAuditLocalServer[] = [];

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'piggercode-u3-'));
    workspaceRoot = join(tempDir, 'workspace');
    mkdirSync(join(workspaceRoot, 'src'), { recursive: true });
    writeFileSync(join(workspaceRoot, 'src', 'app.ts'), 'export const x = 1;\nexport const y = 2;\n', 'utf8');
  });

  afterEach(async () => {
    while (activeServers.length > 0) {
      const srv = activeServers.pop();
      await srv?.stop();
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('allowlists audit_wait in mcpToolCallRequestOptions dynamic timeout calculation', () => {
    const grace = resolveExecutionRunWaitMcpTimeoutGraceMs();
    expect(
      resolveMcpToolCallRequestTimeoutMs({
        toolName: 'audit_wait',
        args: { discussionId: 'd1', afterRevision: 1, timeoutSeconds: 45 },
      }),
    ).toBe(45_000 + grace);

    expect(
      resolveMcpToolCallRequestTimeoutMs({
        toolName: 'mcp__piggercode__audit_wait',
        args: { discussionId: 'd1', afterRevision: 1, timeoutSeconds: 30 },
      }),
    ).toBe(30_000 + grace);
  });

  it('enforces 403 on missing/wrong token or retired childEpoch, survives client disconnect during slow wait, and isolates concurrent sessions', async () => {
    let releaseSlowRound: (() => void) | null = null;
    const slowRoundGate = new Promise<void>((resolve) => {
      releaseSlowRound = resolve;
    });

    const serviceA = new AuditDiscussionService({
      sessionId: 'sess-A',
      primaryAgentId: 'claude',
      workspaceRoot,
      ledgerFilePath: join(tempDir, 'sessions', 'sess-A', 'audit-ledger.json'),
      promptFilePath: join(tempDir, 'hooks-A', 'audit-prompt.txt'),
      initialMode: 'standard',
      executeRound: async () => {
        await slowRoundGate;
        return [
          {
            outcome: 'succeeded',
            participant: {
              slotId: 'auditor-1',
              requestedAgentId: 'codex',
              effectiveAgentId: 'codex',
              effectiveModelId: 'gpt-6.2-sol',
              sameProviderAdversarial: false,
              badges: [],
            },
            rawOutput: JSON.stringify({
              verdict: 'issues_found',
              summary: 'One major issue',
              points: [
                {
                  severity: 'major',
                  title: 'Check boundary',
                  claim: 'Validate input.',
                  evidenceRefs: [{ path: 'src/app.ts', lineStart: 1, lineEnd: 2 }],
                },
              ],
            }),
          },
        ];
      },
    });

    const serviceB = new AuditDiscussionService({
      sessionId: 'sess-B',
      primaryAgentId: 'codex',
      workspaceRoot,
      ledgerFilePath: join(tempDir, 'sessions', 'sess-B', 'audit-ledger.json'),
      promptFilePath: join(tempDir, 'hooks-B', 'audit-prompt.txt'),
      initialMode: 'standard',
      executeRound: async () => [
        {
          outcome: 'succeeded',
          participant: {
            slotId: 'auditor-1',
            requestedAgentId: 'agy',
            effectiveAgentId: 'agy',
            effectiveModelId: 'gemini-4-carbon-low',
            sameProviderAdversarial: false,
            badges: [],
          },
          rawOutput: JSON.stringify({
            verdict: 'no_material_issues',
            summary: 'Clean.',
            points: [],
          }),
        },
      ],
    });

    const serverA = await startSessionAuditLocalServer({ getService: () => serviceA });
    const serverB = await startSessionAuditLocalServer({ getService: () => serviceB });
    activeServers.push(serverA, serverB);

    const epoch1Urls = serverA.getCurrentEndpoints();

    // 1. Missing or wrong token returns 403
    const noTokenRes = await fetch(`${serverA.origin}/mcp/1/wrongtoken`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(noTokenRes.status).toBe(403);

    const rootRes = await fetch(`${serverA.origin}/mcp`, { method: 'POST' });
    expect(rootRes.status).toBe(403);

    // 2. Connect real MCP client to epoch 1 URL and call audit_start
    const mcpClient1 = new Client({ name: 'test-primary', version: '1.0.0' }, { capabilities: {} });
    await mcpClient1.connect(new StreamableHTTPClientTransport(new URL(epoch1Urls.mcpUrl)));

    const listed = await mcpClient1.listTools();
    expect(listed.tools.map((t) => t.name).sort()).toEqual([
      'audit_ack',
      'audit_reply',
      'audit_start',
      'audit_status',
      'audit_wait',
    ]);

    const startCall = await mcpClient1.callTool({
      name: 'audit_start',
      arguments: {
        requestId: 'req-mcp-1',
        brief: {
          kind: 'proposal',
          goal: 'Test slow round & disconnect',
          ownerPaths: ['src/app.ts'],
          summary: 'Proposal summary',
          risksOrAssumptions: [],
        },
      },
    });
    const startPayload = JSON.parse((startCall.content as Array<{ text: string }>)[0]!.text) as {
      status: string;
      discussionId: string;
      revision: number;
    };
    expect(startPayload.status).toBe('running');

    // 3. Simulate client disconnecting mid-wait -> background round must stay running!
    const abortDisconnect = new AbortController();
    const abortedFetch = fetch(`${epoch1Urls.httpAuditUrl}/wait`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        discussionId: startPayload.discussionId,
        afterRevision: startPayload.revision,
        timeoutSeconds: 30,
      }),
      signal: abortDisconnect.signal,
    }).catch(() => null);
    await new Promise((r) => setTimeout(r, 25));
    abortDisconnect.abort();
    await abortedFetch;
    expect(serviceA.isBusy()).toBe(true);

    // 4. Segmented wait: short 1s timeout returns `running`, then releasing round returns `awaiting_primary`
    const shortWait = await mcpClient1.callTool({
      name: 'audit_wait',
      arguments: {
        discussionId: startPayload.discussionId,
        afterRevision: startPayload.revision,
        timeoutSeconds: 1,
      },
    });
    const shortWaitPayload = JSON.parse((shortWait.content as Array<{ text: string }>)[0]!.text) as {
      status: string;
    };
    expect(shortWaitPayload.status).toBe('running');

    const finalWaitPromise = mcpClient1.callTool({
      name: 'audit_wait',
      arguments: {
        discussionId: startPayload.discussionId,
        afterRevision: startPayload.revision,
        timeoutSeconds: 10,
      },
    });
    releaseSlowRound!();
    const finalWait = await finalWaitPromise;
    const finalWaitPayload = JSON.parse((finalWait.content as Array<{ text: string }>)[0]!.text) as {
      status: string;
      revision: number;
    };
    expect(finalWaitPayload.status).toBe('awaiting_primary');
    expect(serviceA.isBusy()).toBe(false);
    await mcpClient1.close();

    // 5. Rotate childEpoch (simulating in-place account switch while paused) -> old epoch 1 returns 403, epoch 2 works!
    const epoch2Urls = serverA.rotateChildEpoch();
    const retiredRes = await fetch(`${epoch1Urls.httpAuditUrl}/status`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(retiredRes.status).toBe(403);

    // Stateless CLI forwarder (`cmdSessionAudit`) against epoch 2 URL succeeds and sees paused ledger
    const lines: string[] = [];
    await cmdSessionAudit(
      ['audit', 'status', '--input-json', JSON.stringify({ discussionId: startPayload.discussionId }), '--json'],
      {
        endpointUrl: epoch2Urls.httpAuditUrl,
        writeStdout: (line) => lines.push(line),
      },
    );
    const cliStatus = JSON.parse(lines.join('\n')) as { ok: boolean; data: { status: string } };
    expect(cliStatus.ok).toBe(true);
    expect(cliStatus.data.status).toBe('awaiting_primary');

    // 6. Kill session A server & service -> concurrent session B remains completely unaffected!
    await serverA.stop();
    await serviceA.dispose();

    const bUrls = serverB.getCurrentEndpoints();
    const bLines: string[] = [];
    await cmdSessionAudit(
      [
        'audit',
        'start',
        '--input-json',
        JSON.stringify({
          requestId: 'b-start-1',
          brief: {
            kind: 'proposal',
            goal: 'Session B independent run',
            ownerPaths: ['src/app.ts'],
            summary: 'Independent',
            risksOrAssumptions: [],
          },
        }),
        '--json',
      ],
      {
        endpointUrl: bUrls.httpAuditUrl,
        writeStdout: (line) => bLines.push(line),
      },
    );
    expect(JSON.parse(bLines.join('\n')).ok).toBe(true);
  });

  it('tells a reopened conversation once that audit is off, although the new process never delivered the ON prompt', async () => {
    const host = await createNativeTerminalAuditHost();
    try {
      const emptyPromptFile = join(tempDir, 'reopened-audit-prompt.txt');
      writeFileSync(emptyPromptFile, '', 'utf8');
      const runHook = () =>
        execFileSync('/bin/sh', ['-c', host.launchWiring.claudeHookCommand], {
          env: { ...process.env, PIGGERCODE_AUDIT_PROMPT_FILE: emptyPromptFile },
          encoding: 'utf8',
        });
      const sessionMetadata = { path: workspaceRoot, host: 'test-host' } as Metadata;

      // A session that never had an audit mode has no audit prompt to take back
      await seedPromptHookStateForReopenedConversation({
        stateFilePath: host.launchWiring.promptHookStateFilePath,
        attachedMetadata: null,
        initialMetadata: sessionMetadata,
      });
      expect(runHook()).toBe('');

      // One whose metadata records a mode may still carry an earlier audit prompt
      await seedPromptHookStateForReopenedConversation({
        stateFilePath: host.launchWiring.promptHookStateFilePath,
        attachedMetadata: {
          ...sessionMetadata,
          [SESSION_AUDIT_DISCUSSION_MODE_METADATA_KEY]: { v: 1, mode: 'off', updatedAt: 1 },
        } as Metadata,
        initialMetadata: sessionMetadata,
      });
      expect(runHook()).toContain('[PIGGERCODE_AUDIT_MODE=off]');
      expect(runHook()).toBe('');
    } finally {
      await host.dispose();
    }
  });

  it('registers session.audit RPC handlers and generates zero-global-pollution launch configs for claude, codex, and agy', async () => {
    const fakeHome = join(tempDir, 'fake-user-home');
    mkdirSync(join(fakeHome, '.gemini'), { recursive: true });
    mkdirSync(join(fakeHome, '.codex'), { recursive: true });
    const globalCodexConfig = join(fakeHome, '.codex', 'config.toml');
    writeFileSync(globalCodexConfig, '# untouched\n', 'utf8');

    const promptFile = join(tempDir, 'hooks', 'audit-prompt.txt');
    const service = new AuditDiscussionService({
      sessionId: 'sess-rpc',
      primaryAgentId: 'claude',
      workspaceRoot,
      ledgerFilePath: join(tempDir, 'sessions', 'sess-rpc', 'audit-ledger.json'),
      promptFilePath: promptFile,
      initialMode: 'off',
      executeRound: async () => [],
    });

    const handlers = new Map<string, (params: unknown) => Promise<unknown>>();
    registerSessionAuditRpcHandlers(
      {
        registerHandler: (method, handler) => {
          handlers.set(method, handler as (params: unknown) => Promise<unknown>);
        },
      },
      service,
    );

    const setRes = (await handlers.get(SESSION_RPC_METHODS.SESSION_AUDIT_SET_MODE)!({
      mode: 'high',
    })) as { ok: boolean; mode: string };
    expect(setRes.ok).toBe(true);
    expect(setRes.mode).toBe('high');
    expect(readFileSync(promptFile, 'utf8')).toContain('PIGGERCODE_AUDIT_MODE=high');

    const getRes = (await handlers.get(SESSION_RPC_METHODS.SESSION_AUDIT_GET)!({})) as {
      ok: boolean;
      mode: string;
    };
    expect(getRes.ok).toBe(true);
    expect(getRes.mode).toBe('high');

    // Verify Claude launch wiring via real createNativeTerminalAuditHost: cross-platform managed-JS UserPromptSubmit hook!
    const realHost = await createNativeTerminalAuditHost();
    try {
      const claudeLaunch = planClaudeNativeTerminalLaunch({
        resumeClaudeSessionId: null,
        firstPrompt: '-leading-dash-prompt',
        controls: {
          permissionMode: 'default',
          agentModeId: null,
          modelId: 'claude-opus-5-5',
          configOptionOverrides: null,
        },
        transcriptExists: () => false,
        newClaudeSessionId: () => 'claude-uuid-1',
        audit: realHost.launchWiring,
      });
      const mcpIdx = claudeLaunch.args.indexOf('--mcp-config');
      const dashDashIdx = claudeLaunch.args.indexOf('--');
      expect(mcpIdx).toBeGreaterThanOrEqual(0);
      expect(mcpIdx).toBeLessThan(dashDashIdx);
      const settingsIdx = claudeLaunch.args.indexOf('--settings');
      const parsedClaudeSettings = JSON.parse(claudeLaunch.args[settingsIdx + 1]!) as {
        tui: string;
        hooks: { UserPromptSubmit: Array<{ hooks: Array<{ command: string }> }> };
      };
      expect(parsedClaudeSettings.tui).toBe('fullscreen');
      expect(parsedClaudeSettings.hooks.UserPromptSubmit).toHaveLength(1);
      const claudeHookCommand = parsedClaudeSettings.hooks.UserPromptSubmit[0]!.hooks[0]!.command;
      expect(claudeHookCommand).not.toContain('if [ -s');

      const claudeHookEnv = { ...process.env, PIGGERCODE_AUDIT_PROMPT_FILE: promptFile };
      // Turn 1 while ON -> emits [PIGGERCODE_AUDIT_MODE=high]
      const claudeOn1 = execFileSync('/bin/sh', ['-c', claudeHookCommand], {
        env: claudeHookEnv,
        encoding: 'utf8',
      });
      expect(claudeOn1).toContain('[PIGGERCODE_AUDIT_MODE=high]');
      // Turn 2 while still ON -> STILL emits [PIGGERCODE_AUDIT_MODE=high] (survives Claude compaction!)
      const claudeOn2 = execFileSync('/bin/sh', ['-c', claudeHookCommand], {
        env: claudeHookEnv,
        encoding: 'utf8',
      });
      expect(claudeOn2).toContain('[PIGGERCODE_AUDIT_MODE=high]');
      // Toggled OFF mid-session -> emits [PIGGERCODE_AUDIT_MODE=off] once!
      writeFileSync(promptFile, '', 'utf8');
      const claudeOff1 = execFileSync('/bin/sh', ['-c', claudeHookCommand], {
        env: claudeHookEnv,
        encoding: 'utf8',
      });
      expect(claudeOff1).toContain('[PIGGERCODE_AUDIT_MODE=off]');
      // Subsequent OFF turns -> emits nothing (zero token waste!)
      const claudeOff2 = execFileSync('/bin/sh', ['-c', claudeHookCommand], {
        env: claudeHookEnv,
        encoding: 'utf8',
      });
      expect(claudeOff2).toBe('');
      // Restore prompt file for subsequent Agy assertions below
      await handlers.get(SESSION_RPC_METHODS.SESSION_AUDIT_SET_MODE)!({ mode: 'high' });
    } finally {
      await realHost.dispose();
    }

    // Verify Codex launch wiring: -c mcp_servers.piggercode.* + turn-scoped disabled developer_instructions, zero ~/.codex edits
    const codexLaunch = planCodexNativeTerminalLaunch({
      resumeThreadId: null,
      firstPrompt: 'hello',
      controls: {
        permissionMode: 'default',
        agentModeId: null,
        modelId: 'gpt-6.2-sol',
        configOptionOverrides: null,
      },
      accountLogin: false,
      audit: {
        mcpBridgeCommand: process.execPath,
        mcpBridgeArgs: ['/tmp/remoteMcpStdioBridge.mjs'],
        mcpBridgeConfigFilePath: '/tmp/codex-bridge.json',
      },
    });
    expect(codexLaunch.args.some((a) => a.includes('mcp_servers.piggercode.command='))).toBe(true);
    expect(codexLaunch.args.some((a) => a.includes('mcp_servers.piggercode.tools.audit_start.approval_mode="approve"'))).toBe(true);
    const codexDevInstr = codexLaunch.args.find((a) => a.startsWith('developer_instructions='));
    expect(codexDevInstr).toBeDefined();
    expect(codexDevInstr).toMatch(/current task|next non-trivial/i);
    expect(codexDevInstr).toContain(AUDIT_BRIEF_WRITING_RULES);
    expect(readFileSync(globalCodexConfig, 'utf8')).toBe('# untouched\n');

    // Verify Agy launch wiring: --add-dir=<stateDir> with .agents/hooks.json & SKILL.md, cleaned on stop, zero ~/.gemini writes
    const fakeAgyBin = join(tempDir, 'fake-agy-noop');
    writeFileSync(fakeAgyBin, '#!/bin/sh\nexit 0\n', { encoding: 'utf8', mode: 0o755 });
    const hermeticAgyTerminal = createAgyNativeTerminal({
      requestLaunchAccount: async () => ({ error: 'offline' }),
      sendAccountSession: async () => ({ error: 'offline' }),
      sendUsage: async () => null,
      createPane: () => null,
      realHomeDir: () => fakeHome,
      isHomeAdopted: async () => false,
      resolveAgy: () => ({ command: fakeAgyBin, args: [] }),
      resolveStatusLineCommand: async () => null,
      syncSharedFoldersRule: async () => undefined,
    });
    const planAgyChild = () => hermeticAgyTerminal.planLaunch({
      directory: workspaceRoot,
      resumeId: null,
      firstPrompt: null,
      controls: {
        permissionMode: 'default',
        agentModeId: null,
        modelId: 'gemini-4-carbon-high',
        configOptionOverrides: null,
      },
      audit: {
        promptFilePath: promptFile,
        promptHookStateFilePath: join(tempDir, 'audit-prompt-hook-state.txt'),
        claudeHookCommand: `${process.execPath} -e ""`,
        httpAuditUrl: 'http://127.0.0.1:43210/audit/1/tok',
        mcpConfigFilePath: join(tempDir, 'agy-mcp.json'),
        mcpBridgeCommand: process.execPath,
        mcpBridgeArgs: ['/tmp/bridge.mjs'],
        mcpBridgeConfigFilePath: join(tempDir, 'agy-bridge.json'),
        cliCommand: process.execPath,
        cliArgs: ['/tmp/piggercode.mjs'],
      },
    });
    const agyPlanned = await planAgyChild();

    const addDirArg = agyPlanned.cli.args.find((a) => a.startsWith('--add-dir='));
    expect(addDirArg).toBeDefined();
    const stateDir = addDirArg!.slice('--add-dir='.length);

    await agyPlanned.beforeStart?.();
    const hooksJsonPath = join(stateDir, '.agents', 'hooks.json');
    expect(existsSync(hooksJsonPath)).toBe(true);
    expect(existsSync(join(stateDir, '.agents', 'skills', 'piggercode-audit', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(fakeHome, '.gemini', 'config'))).toBe(false);

    // Execute Agy PreInvocation hook for real: must follow Antigravity named-hook schema and emit JSON injectSteps!
    const parsedAgyHooks = JSON.parse(readFileSync(hooksJsonPath, 'utf8')) as Record<
      string,
      { PreInvocation?: Array<{ type?: string; command: string }> }
    >;
    expect(parsedAgyHooks.hooks).toBeUndefined();
    const preInvocationHandler = parsedAgyHooks['piggercode-audit']?.PreInvocation?.[0];
    expect(preInvocationHandler?.command).toBeTruthy();

    const hookEnv = { ...process.env, PIGGERCODE_AUDIT_PROMPT_FILE: promptFile };
    const firstOut = JSON.parse(
      execFileSync('/bin/sh', ['-c', preInvocationHandler!.command], {
        cwd: join(stateDir, '.agents'),
        env: hookEnv,
        encoding: 'utf8',
      }),
    ) as { injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }> };
    const injectedOnText = firstOut.injectSteps?.[0]?.systemMessage?.systemMessage ?? '';
    expect(injectedOnText).toContain('[PIGGERCODE_AUDIT_MODE=high]');
    expect(injectedOnText).toMatch(/root-cause diagnosis|planning/i);

    // Unchanged second invocation emits empty JSON {} without re-injecting duplicate prompt
    const repeatOut = JSON.parse(
      execFileSync('/bin/sh', ['-c', preInvocationHandler!.command], {
        cwd: join(stateDir, '.agents'),
        env: hookEnv,
        encoding: 'utf8',
      }),
    ) as { injectSteps?: unknown[] };
    expect(repeatOut.injectSteps ?? []).toHaveLength(0);

    // An account switch starts the conversation in a new agy child with a new state dir; toggling session audit OFF
    // afterwards still emits an explicit [PIGGERCODE_AUDIT_MODE=off] override there
    const switchedChild = await planAgyChild();
    await switchedChild.beforeStart?.();
    const switchedStateDir = switchedChild.cli.args.find((a) => a.startsWith('--add-dir='))!.slice('--add-dir='.length);
    expect(switchedStateDir).not.toBe(stateDir);
    const switchedHooks = JSON.parse(readFileSync(join(switchedStateDir, '.agents', 'hooks.json'), 'utf8')) as Record<
      string,
      { PreInvocation?: Array<{ type?: string; command: string }> }
    >;
    await handlers.get(SESSION_RPC_METHODS.SESSION_AUDIT_SET_MODE)!({ mode: 'off' });
    const offOut = JSON.parse(
      execFileSync('/bin/sh', ['-c', switchedHooks['piggercode-audit']!.PreInvocation![0]!.command], {
        cwd: join(switchedStateDir, '.agents'),
        env: hookEnv,
        encoding: 'utf8',
      }),
    ) as { injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }> };
    expect(offOut.injectSteps?.[0]?.systemMessage?.systemMessage ?? '').toContain(
      '[PIGGERCODE_AUDIT_MODE=off]',
    );
    rmSync(stateDir, { recursive: true, force: true });
    rmSync(switchedStateDir, { recursive: true, force: true });

    // Follow-up round prompt carries Kind: proposal and clarifies pre-edit proposal semantics
    const followUpPrompt = buildAuditRoundFollowUpPrompt({
      ledger: {
        v: 1,
        sessionId: 'sess-rpc',
        primaryAgentId: 'agy',
        discussionId: 'disc-prop-1',
        revision: 3,
        tier: 'standard',
        round: 2,
        maxRounds: 2,
        status: 'running',
        brief: {
          kind: 'proposal',
          goal: 'Verify proposal delta semantics',
          ownerPaths: ['src/app.ts'],
          summary: 'Initial proposal',
          risksOrAssumptions: [],
        },
        participants: [],
        roundsHistory: [],
        points: [],
        pendingUserAction: null,
        approvedReserveKeys: [],
        finalDirective: null,
        directiveRevision: null,
        ackedDirectiveRevision: null,
        committedMutations: [],
        createdAtMs: 1,
        updatedAtMs: 2,
      },
      latestDeltaSummary: 'Planned revision',
      sameProviderAdversarial: false,
    });
    expect(followUpPrompt).toContain('- Kind: proposal');
    expect(followUpPrompt).toMatch(/have NOT been modified yet|before modifying/i);
    expect(followUpPrompt).toMatch(/language.*goal|same.*language/i);

    const r1Prompt = buildAuditRound1Prompt({
      brief: {
        kind: 'proposal',
        goal: '修复审计讨论阻塞问题',
        ownerPaths: ['src/app.ts'],
        summary: '模型自主收敛',
        risksOrAssumptions: [],
      },
      primaryAgentId: 'agy',
      sameProviderAdversarial: false,
    });
    expect(r1Prompt).toMatch(/language.*goal|same.*language/i);

    // Canonical turn-completion hook fires once on working -> waiting -> idle, never mid-turn
    let turnFinishedCount = 0;
    const reporter = createNativeTerminalActivityReporter({
      session: {
        sessionId: 'sess-turn-hook',
        sendSessionEvent: () => undefined,
        updateAgentState: async (fn: any) => fn({}),
        getMetadataSnapshot: () => null,
        getAgentStateSnapshot: () => null,
        sessionTurnLifecycle: {
          beginTurn: async () => undefined,
          completeTurn: async () => undefined,
        },
      } as any,
      agentName: 'Antigravity',
      agentId: 'agy',
      logPrefix: '[test]',
      pushSender: { sendPushNotification: async () => undefined } as any,
      readAccountSettings: () => null,
      onTurnFinished: () => {
        turnFinishedCount += 1;
      },
    } as any);
    reporter.report({ kind: 'idle' });
    expect(turnFinishedCount).toBe(0);
    reporter.report({ kind: 'working' });
    reporter.report({ kind: 'waiting', on: 'permission' });
    expect(turnFinishedCount).toBe(0);
    reporter.report({ kind: 'idle', background: true });
    expect(turnFinishedCount).toBe(0);
    reporter.report({ kind: 'idle' });
    expect(turnFinishedCount).toBe(1);
    reporter.report({ kind: 'idle' });
    expect(turnFinishedCount).toBe(1);
  });
});
