import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createClaudeUnifiedAcceptedPromptTranscriptDiscovery } from '../acceptedPromptTranscriptDiscovery';
import { createClaudeUnifiedTuiControlController } from './controller';
import { createFakeControlPort, type FakeControlPort } from './fakeControlPort';
import { createClaudeSettingsGuard, type SettingsGuard } from './settingsGuard';
import { DEFAULT_CLAUDE_TUI_CONTROL_TIMINGS, type ClaudeTuiControlControllerDeps } from './types';

const tempRoots: string[] = [];
afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeGuard(): Promise<SettingsGuard> {
  const dir = await mkdtemp(join(tmpdir(), 'claude-controller-'));
  tempRoots.push(dir);
  await writeFile(join(dir, 'settings.json'), '{}', 'utf8');
  return createClaudeSettingsGuard({ configDir: dir });
}

async function controllerFor(port: FakeControlPort, overrides?: Partial<ClaudeTuiControlControllerDeps>) {
  const deps: ClaudeTuiControlControllerDeps = {
    port,
    featureEnabled: true,
    settingsGuard: await makeGuard(),
    wait: async () => undefined,
    timings: DEFAULT_CLAUDE_TUI_CONTROL_TIMINGS,
    nowMs: () => 1000,
    ...overrides,
  };
  return createClaudeUnifiedTuiControlController(deps);
}

const IDLE = ['╭─────╮', '│ >   │', '╰─────╯', '  ? for shortcuts'].join('\n');
const ACCEPT = ['╭─────╮', '│ >   │', '╰─────╯', '  ⏵⏵ accept edits on (shift+tab to cycle)'].join('\n');
const MODEL_OK = ['Set model to Sonnet 4.6 and saved as your default', '╭─────╮', '│ >   │', '╰─────╯'].join('\n');
const EFFORT_OK = ['Set reasoning effort to high', '╭─────╮', '│ >   │', '╰─────╯'].join('\n');
const GENERATING = ['● working', '✶ Forging… (10s · esc to interrupt)', '  ⏸ manual'].join('\n');

describe('createClaudeUnifiedTuiControlController — ordering and aggregation', () => {
  it('applies model → effort → permission mode in order and lets the prompt proceed', async () => {
    const port = createFakeControlPort({
      captures: [
        IDLE, IDLE, MODEL_OK, // model
        IDLE, IDLE, EFFORT_OK, // effort
        IDLE, ACCEPT, // mode cycle default → acceptEdits
      ],
    });
    const controller = await controllerFor(port);

    const outcome = await controller.applyDesiredRuntimeConfig({
      desired: { model: 'sonnet', reasoningEffort: 'high', permissionMode: 'acceptEdits' },
      reason: 'before_prompt',
    });

    expect(outcome.status).toBe('applied');
    expect(outcome.promptMayProceed).toBe(true);
    expect(outcome.changes.map((c) => c.key)).toEqual(['model', 'reasoningEffort', 'permissionMode']);

    const modelIdx = port.sentLiteral.indexOf('/model sonnet');
    const effortIdx = port.sentLiteral.indexOf('/effort high');
    expect(modelIdx).toBeGreaterThanOrEqual(0);
    expect(effortIdx).toBeGreaterThan(modelIdx);
    expect(port.sentKeys).toContain('ShiftTab');
    // Never uses /permissions as a mode setter.
    expect(port.sentLiteral.some((t) => t.startsWith('/permissions'))).toBe(false);
  });

  it('maps plan mode onto the sessionMode change key', async () => {
    const port = createFakeControlPort({ captures: [['╭─╮', '│ >│', '╰─╯', '  ⏸ plan mode on (shift+tab to cycle)'].join('\n')] });
    const controller = await controllerFor(port);
    const outcome = await controller.applyDesiredRuntimeConfig({ desired: { agentModeId: 'plan', permissionMode: 'default' }, reason: 'out_of_band' });
    expect(outcome.changes[0]?.key).toBe('sessionMode');
    expect(outcome.changes[0]?.status).toBe('applied');
  });

  it('reports maxThinkingTokens as unsupported without blocking the prompt', async () => {
    const port = createFakeControlPort({ captures: [IDLE] });
    const controller = await controllerFor(port);
    const outcome = await controller.applyDesiredRuntimeConfig({ desired: { maxThinkingTokens: 4096 } });
    expect(outcome.changes[0]).toMatchObject({ key: 'maxThinkingTokens', status: 'unsupported' });
    expect(outcome.promptMayProceed).toBe(true);
  });
});

describe('createClaudeUnifiedTuiControlController — ultracode (session-only setting)', () => {
  // Claude Code 2.1.336 (12-04 probe): `/effort ultracode on|off` keeps the effort level and prints
  // the same reply every time, so the screen cannot tell this command's reply from an older one.
  // Each run also writes a command row and a reply row (parentUuid = the command row) to the
  // session transcript; only that pairing answers for one submission.
  const ON_REPLY = 'Ultracode on (this session only): dynamic workflows on every task. Effort stays high.';
  const OFF_REPLY = 'Ultracode off. Effort stays high.';
  const screenWith = (...rows: string[]) => [...rows, '╭─────╮', '│ >   │', '╰─────╯', '  ? for shortcuts'].join('\n');
  const OLD_ON_ON_SCREEN = screenWith('❯ /effort ultracode on', `  ⎿  ${ON_REPLY}`);

  /** The real transcript pairing, fed the rows Claude writes when it runs a command. */
  function ultracodeTranscript() {
    const discovery = createClaudeUnifiedAcceptedPromptTranscriptDiscovery({ acceptedPromptWindowMs: 5_000, nowMs: () => 1_000 });
    let rows = 0;
    return {
      deps: {
        onControlCommandWillSubmit: (text: string) => discovery.recordIndependentControlCommand({ message: text }),
        readControlCommandReply: (submissionId: string) => discovery.readIndependentControlCommandReply(submissionId),
      } satisfies Partial<ClaudeTuiControlControllerDeps>,
      write(args: string, reply: string) {
        rows += 1;
        const common = { type: 'user', promptId: `p-${rows}`, timestamp: new Date(1_100 + rows).toISOString() } as const;
        discovery.observeControlCommandTranscript({ ...common, uuid: `command-${rows}`, parentUuid: `caveat-${rows}`,
          message: { role: 'user', content: `<command-name>/effort</command-name>\n            <command-message>effort</command-message>\n            <command-args>${args}</command-args>` } });
        discovery.observeControlCommandTranscript({ ...common, uuid: `stdout-${rows}`, parentUuid: `command-${rows}`,
          message: { role: 'user', content: `<local-command-stdout>${reply}</local-command-stdout>` } });
      },
    };
  }

  /** A port whose Enter makes Claude answer the ultracode command just typed with `reply`. */
  function portAnswering(captures: readonly string[], transcript: ReturnType<typeof ultracodeTranscript>, reply: (args: string) => string | null) {
    const port: FakeControlPort = createFakeControlPort({
      captures,
      onSendSpecialKey: (key) => {
        const typed = port.sentLiteral.at(-1) ?? '';
        if (key !== 'Enter' || !typed.startsWith('/effort ultracode')) return;
        const args = typed.slice('/effort '.length);
        const text = reply(args);
        if (text !== null) transcript.write(args, text);
      },
    });
    return port;
  }

  it('turns ultracode on with /effort ultracode on and verifies it from that command\'s own reply', async () => {
    const transcript = ultracodeTranscript();
    const port = portAnswering([IDLE, IDLE, screenWith('❯ /effort ultracode on', `  ⎿  ${ON_REPLY}`)], transcript, () => ON_REPLY);
    const controller = await controllerFor(port, transcript.deps);

    const outcome = await controller.applyDesiredRuntimeConfig({ desired: { ultracode: true }, reason: 'before_prompt' });

    expect(port.sentLiteral).toEqual(['/effort ultracode on']);
    expect(outcome.promptMayProceed).toBe(true);
    expect(outcome.changes).toEqual([
      expect.objectContaining({ key: 'launchOption', requested: true, status: 'applied', effective: true }),
    ]);
  });

  it('turns ultracode off with its own command, whatever the effort control in the same batch does', async () => {
    const transcript = ultracodeTranscript();
    const port = portAnswering([IDLE, IDLE, EFFORT_OK, IDLE, IDLE, IDLE], transcript, () => OFF_REPLY);
    const controller = await controllerFor(port, transcript.deps);

    const outcome = await controller.applyDesiredRuntimeConfig({
      desired: { reasoningEffort: 'high', ultracode: false },
      reason: 'before_prompt',
    });

    // Claude 2.1.336: `/effort <level>` keeps ultracode on, so setting a level never turns it off.
    expect(port.sentLiteral).toEqual(['/effort high', '/effort ultracode off']);
    expect(outcome.changes.map((c) => c.key)).toEqual(['reasoningEffort', 'launchOption']);
    expect(outcome.changes[1]).toMatchObject({ key: 'launchOption', requested: false, status: 'applied', effective: false });
  });

  it('turns ultracode off after switching to a model that does not offer it', async () => {
    const transcript = ultracodeTranscript();
    const port = portAnswering([IDLE, IDLE, MODEL_OK, IDLE, IDLE, IDLE], transcript, () => OFF_REPLY);
    const controller = await controllerFor(port, transcript.deps);

    const outcome = await controller.applyDesiredRuntimeConfig({
      desired: { model: 'claude-sonnet-4-6', ultracode: false },
      reason: 'before_prompt',
    });

    expect(port.sentLiteral).toEqual(['/model claude-sonnet-4-6', '/effort ultracode off']);
    expect(outcome.changes[1]).toMatchObject({ key: 'launchOption', status: 'applied', effective: false });
    expect(outcome.promptMayProceed).toBe(true);
  });

  it('does not count an identical earlier reply on screen as this command\'s result', async () => {
    const transcript = ultracodeTranscript();
    // The earlier group is still at the bottom and the top of the screen moves, but Claude never
    // answers this submission.
    const port = portAnswering([OLD_ON_ON_SCREEN, OLD_ON_ON_SCREEN, screenWith('older line scrolled', '❯ /effort ultracode on', `  ⎿  ${ON_REPLY}`)], transcript, () => null);
    const controller = await controllerFor(port, transcript.deps);

    const outcome = await controller.applyDesiredRuntimeConfig({ desired: { ultracode: true }, reason: 'before_prompt' });

    expect(outcome.changes[0]).toMatchObject({ key: 'launchOption', status: 'applied', timing: 'queued_until_safe_window', reason: 'delivered_unverified' });
    expect(outcome.changes[0]?.effective).toBeUndefined();
  });

  it('verifies from this command\'s reply even when the screen looks exactly as it did before Enter', async () => {
    const transcript = ultracodeTranscript();
    const port = portAnswering([OLD_ON_ON_SCREEN], transcript, () => ON_REPLY);
    const controller = await controllerFor(port, transcript.deps);

    const outcome = await controller.applyDesiredRuntimeConfig({ desired: { ultracode: true }, reason: 'before_prompt' });

    expect(outcome.changes[0]).toMatchObject({ key: 'launchOption', status: 'applied', effective: true });
  });

  it.each([
    ['Ultracode needs dynamic workflows turned on (see /config). Options: low, medium, high, xhigh, max, auto', true, 'needs_dynamic_workflows'],
    ['Ultracode isn\'t available on Sonnet 4.6. Options: low, medium, high', true, 'unavailable_on_model'],
    ['Effort is fixed on Mix', false, 'effort_fixed'],
    ['Unknown option: ultracode off. Options: low, medium, high, xhigh, max, auto', false, 'unknown_option'],
    ['Something Claude has never said before', true, 'unrecognized_reply'],
  ])('fails with Claude\'s own reason when it answers %j', async (reply, on, reason) => {
    const transcript = ultracodeTranscript();
    const port = portAnswering([IDLE, IDLE, IDLE], transcript, () => reply);
    const controller = await controllerFor(port, transcript.deps);

    const outcome = await controller.applyDesiredRuntimeConfig({ desired: { ultracode: on }, reason: 'before_prompt' });

    expect(port.sentLiteral).toEqual([`/effort ultracode ${on ? 'on' : 'off'}`]);
    expect(outcome.changes[0]).toMatchObject({ key: 'launchOption', requested: on, status: 'failed', reason });
  });

  it('ignores an older refusal still on screen and takes this command\'s reply', async () => {
    const transcript = ultracodeTranscript();
    const oldRefusal = screenWith('❯ /effort ultracode on', '  ⎿  Ultracode needs dynamic workflows turned on (see /config). Options: low');
    const port = portAnswering([oldRefusal, oldRefusal, oldRefusal, oldRefusal], transcript, () => ON_REPLY);
    const controller = await controllerFor(port, transcript.deps);

    const outcome = await controller.applyDesiredRuntimeConfig({ desired: { ultracode: true }, reason: 'before_prompt' });

    expect(outcome.changes[0]).toMatchObject({ key: 'launchOption', status: 'applied', effective: true });
  });
});

describe('createClaudeUnifiedTuiControlController — prompt gating', () => {
  it('keeps mode-dependent prompts gated while the footer is clipped and retries the pending control when visible', async () => {
    const cropped = ['────────────────────', '❯ ', '────────────────────', '  Opus 5.5'].join('\n');
    const port = createFakeControlPort({ captures: [cropped, ACCEPT] });
    const controller = await controllerFor(port);

    const blocked = await controller.applyDesiredRuntimeConfig({ desired: { permissionMode: 'acceptEdits' }, reason: 'before_prompt' });
    expect(blocked.promptMayProceed).toBe(false);
    expect(blocked.changes[0]).toMatchObject({ reason: 'permission_mode_not_visible', timing: 'queued_until_safe_window' });
    expect(port.sentKeys).toEqual([]);

    const retry = await controller.applyDesiredRuntimeConfig({ desired: {}, reason: 'before_prompt' });
    expect(retry.promptMayProceed).toBe(true);
    expect(retry.changes[0]).toMatchObject({ key: 'permissionMode', status: 'applied', effective: 'acceptEdits' });
    expect(port.sentKeys).toEqual([]);
  });

  it('blocks the prompt when a required control fails (B7, C7)', async () => {
    // The command never leaves the slash picker (genuinely not delivered). A clean composer with a
    // missing confirmation is no longer a definitive failure (L2: delivered-but-unverified).
    const STUCK = ['\u256d\u2500\u2500\u256e', '\u2502 > /model son \u2502', '\u2570\u2500\u2500\u256f', '  /model \u2014 switch the active model'].join('\n');
    const port = createFakeControlPort({ captures: [IDLE, IDLE, STUCK] });
    const controller = await controllerFor(port);
    const outcome = await controller.applyDesiredRuntimeConfig({ desired: { model: 'sonnet' } });
    expect(outcome.status).toBe('failed');
    expect(outcome.promptMayProceed).toBe(false);
  });

  it('converts a thrown control (e.g. settings lock timeout) into a failed change, not a rejected promise', async () => {
    const port = createFakeControlPort({ captures: [IDLE, IDLE, MODEL_OK] });
    const throwingGuard: SettingsGuard = {
      async acquire() {
        throw new Error('timed out acquiring Claude settings lock');
      },
    };
    const controller = await controllerFor(port, { settingsGuard: throwingGuard });

    const outcome = await controller.applyDesiredRuntimeConfig({ desired: { model: 'sonnet' } });
    expect(outcome.status).toBe('failed');
    expect(outcome.promptMayProceed).toBe(false);
  });

  it('schedules model for next idle on a busy turn and blocks the prompt (B6)', async () => {
    const port = createFakeControlPort({ captures: [GENERATING] });
    const controller = await controllerFor(port);

    const busy = await controller.applyDesiredRuntimeConfig({ desired: { model: 'sonnet' } });
    expect(busy.changes[0]).toMatchObject({ status: 'applied', timing: 'next_idle' });
    expect(busy.promptMayProceed).toBe(false);
    expect(port.sentLiteral).toHaveLength(0);
  });

  it('re-applies a scheduled control on the next apply when the window is safe', async () => {
    const port = createFakeControlPort({ captures: [GENERATING, IDLE, IDLE, MODEL_OK] });
    const controller = await controllerFor(port);

    await controller.applyDesiredRuntimeConfig({ desired: { model: 'sonnet' } }); // busy → scheduled
    const retry = await controller.applyDesiredRuntimeConfig({ desired: {} }); // pulls pending model, now idle

    expect(retry.status).toBe('applied');
    expect(retry.promptMayProceed).toBe(true);
    expect(port.sentLiteral).toContain('/model sonnet');
  });
});

describe('createClaudeUnifiedTuiControlController — feature gate (B15)', () => {
  it('returns restart/unsupported fallbacks and never touches the terminal when disabled', async () => {
    const port = createFakeControlPort({ captures: [IDLE] });
    const controller = await controllerFor(port, { featureEnabled: false });

    const outcome = await controller.applyDesiredRuntimeConfig({
      desired: { model: 'sonnet', maxThinkingTokens: 4096 },
    });

    expect(outcome.changes.find((c) => c.key === 'model')?.status).toBe('requires_restart');
    expect(outcome.changes.find((c) => c.key === 'maxThinkingTokens')?.status).toBe('unsupported');
    expect(outcome.promptMayProceed).toBe(true);
    expect(port.captureCount()).toBe(0);
    expect(port.sentLiteral).toHaveLength(0);
  });
});

describe('createClaudeUnifiedTuiControlController — lock, reconcile, dispose', () => {
  it('owns only the recognized dialog for the active PiggerCode slash control', async () => {
    let releaseWait!: () => void;
    let held = false;
    const wait = vi.fn(() => {
      if (held) return Promise.resolve();
      held = true;
      return new Promise<void>((resolve) => {
        releaseWait = resolve;
      });
    });
    const port = createFakeControlPort({ captures: [IDLE, IDLE, EFFORT_OK] });
    const controller = await controllerFor(port, { wait });

    const apply = controller.applyDesiredRuntimeConfig({ desired: { reasoningEffort: 'high' } });
    await vi.waitFor(() => expect(wait).toHaveBeenCalled());

    expect(controller.ownsDialog('effort_change')).toBe(true);
    expect(controller.ownsDialog('switch_model')).toBe(false);

    releaseWait();
    await apply;
    expect(controller.ownsDialog('effort_change')).toBe(false);
  });

  it('serializes concurrent control ops behind the terminal lock', async () => {
    const port = createFakeControlPort({ captures: [IDLE, IDLE, MODEL_OK, IDLE, IDLE, EFFORT_OK] });
    const controller = await controllerFor(port);

    const first = controller.applyDesiredRuntimeConfig({ desired: { model: 'sonnet' } });
    expect(controller.isControlInFlight()).toBe(true);
    const second = controller.applyDesiredRuntimeConfig({ desired: { reasoningEffort: 'high' } });

    await Promise.all([first, second]);
    expect(controller.isControlInFlight()).toBe(false);
    // Serialized: model command fully precedes effort command (no interleave).
    expect(port.sentLiteral).toEqual(['/model sonnet', '/effort high']);
  });

  it('updates last-verified config from provider prompt-submit metadata', async () => {
    const port = createFakeControlPort({ captures: [IDLE] });
    const controller = await controllerFor(port);

    controller.reconcileAfterProviderPromptSubmit({ model: 'claude-sonnet-4-6', permissionMode: 'acceptEdits', reasoningEffort: 'high' });

    expect(controller.getLastVerifiedRuntimeConfig()).toMatchObject({
      model: 'claude-sonnet-4-6',
      reasoningEffort: 'high',
      modeMarker: 'acceptEdits',
      verifiedAtMs: 1000,
    });
  });

  it('disposes cleanly and fails closed afterward', async () => {
    const port = createFakeControlPort({ captures: [IDLE] });
    const controller = await controllerFor(port);

    await controller.dispose();
    expect(controller.isControlInFlight()).toBe(false);

    const outcome = await controller.applyDesiredRuntimeConfig({ desired: { model: 'sonnet' } });
    expect(outcome.status).toBe('failed');
    expect(outcome.promptMayProceed).toBe(false);
  });
});

describe('createClaudeUnifiedTuiControlController — stuck-overlay escalation and verified skip (L5)', () => {
  const USER_DRAFT = ['╭───────────────╮', '│ > user draft  │', '╰───────────────╯'].join('\n');

  it('escalates to requires_interactive_control after bounded consecutive unsafe-overlay deferrals', async () => {
    const port = createFakeControlPort({ captures: [USER_DRAFT] });
    const controller = await controllerFor(port);

    const statuses: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const outcome = await controller.applyDesiredRuntimeConfig({
        desired: { reasoningEffort: 'medium' },
        reason: 'before_prompt',
      });
      statuses.push(`${outcome.changes[0].status}:${outcome.changes[0].timing ?? ''}`);
    }

    // Three bounded deferrals, then a single escalation that stops the blind retry loop.
    expect(statuses.slice(0, 3)).toEqual([
      'applied:queued_until_safe_window',
      'applied:queued_until_safe_window',
      'applied:queued_until_safe_window',
    ]);
    expect(statuses[3]).toBe('requires_interactive_control:');
    expect(port.sentLiteral).toHaveLength(0);
  });

  it('resets the escalation counter once a safe window resolves the control', async () => {
    const EFFORT_MEDIUM = ['Set effort level to medium', '╭─────╮', '│ >   │', '╰─────╯'].join('\n');
    const port = createFakeControlPort({ captures: [USER_DRAFT, USER_DRAFT, IDLE, IDLE, EFFORT_MEDIUM] });
    const controller = await controllerFor(port);

    await controller.applyDesiredRuntimeConfig({ desired: { reasoningEffort: 'medium' } });
    await controller.applyDesiredRuntimeConfig({ desired: { reasoningEffort: 'medium' } });
    const resolved = await controller.applyDesiredRuntimeConfig({ desired: { reasoningEffort: 'medium' } });

    expect(resolved.status).toBe('applied');
    expect(resolved.changes[0].effective).toBe('medium');
  });

  it('skips a control whose requested value already matches the verified config (no TUI bytes)', async () => {
    const port = createFakeControlPort({ captures: [IDLE] });
    const controller = await controllerFor(port);
    controller.reconcileAfterProviderPromptSubmit({ reasoningEffort: 'medium', permissionMode: 'acceptEdits' });

    const outcome = await controller.applyDesiredRuntimeConfig({
      desired: { reasoningEffort: 'medium', permissionMode: 'acceptEdits' },
      reason: 'before_prompt',
    });

    expect(outcome.status).toBe('applied');
    expect(outcome.promptMayProceed).toBe(true);
    expect(outcome.changes.map((c) => `${c.key}:${c.timing}`)).toEqual([
      'reasoningEffort:skipped_already_effective',
      'permissionMode:skipped_already_effective',
    ]);
    expect(port.sentLiteral).toHaveLength(0);
    expect(port.sentKeys).toHaveLength(0);
    expect(port.captureCount()).toBe(0);
  });
});

describe('createClaudeUnifiedTuiControlController — effort dialog declined/confirmed (incident cmq8y3nlx, L6)', () => {
  const EFFORT_DIALOG = [
    '❯ /effort high',
    '   Change effort level?',
    '   This conversation is cached for the current effort level. Switching to high means the full history gets',
    '   re-read on your next message.',
    '   ❯ 1. Yes, switch to high',
    '     2. No, go back',
  ].join('\n');
  const EFFORT_KEPT = ['❯ /effort high', '  ⎿  Kept effort level as low', '╭─────╮', '│ >   │', '╰─────╯'].join('\n');
  const EFFORT_SET_HIGH = ['❯ /effort high', '  ⎿  Set effort level to high (saved as your default for new sessions): Comprehensive', '╭─────╮', '│ >   │', '╰─────╯'].join('\n');

  it('escalates repeated dialog-declined failures once to requires_interactive_control (L5 composition)', async () => {
    const attempt = [IDLE, IDLE, EFFORT_DIALOG, EFFORT_KEPT];
    const port = createFakeControlPort({ captures: [...attempt, ...attempt, ...attempt, ...attempt] });
    const controller = await controllerFor(port);

    const statuses: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const outcome = await controller.applyDesiredRuntimeConfig({
        desired: { reasoningEffort: 'high' },
        reason: 'before_prompt',
      });
      statuses.push(`${outcome.changes[0].status}:${outcome.changes[0].reason ?? ''}`);
      expect(outcome.promptMayProceed).toBe(false);
    }

    expect(statuses.slice(0, 3)).toEqual([
      'failed:effort_change_declined_by_dialog_default',
      'failed:effort_change_declined_by_dialog_default',
      'failed:effort_change_declined_by_dialog_default',
    ]);
    expect(statuses[3]).toBe('requires_interactive_control:stuck_dialog_decline:effort_change_declined_by_dialog_default');
  });

  it('updates lastVerified after a dialog-confirmed switch so the next apply converges without TUI bytes (L5d)', async () => {
    const port = createFakeControlPort({ captures: [IDLE, IDLE, EFFORT_DIALOG, EFFORT_SET_HIGH] });
    const controller = await controllerFor(port);

    const first = await controller.applyDesiredRuntimeConfig({ desired: { reasoningEffort: 'high' }, reason: 'before_prompt' });
    expect(first.changes[0]).toMatchObject({ status: 'applied', effective: 'high' });

    const capturesAfterFirst = port.captureCount();
    const second = await controller.applyDesiredRuntimeConfig({ desired: { reasoningEffort: 'high' }, reason: 'before_prompt' });
    expect(second.changes[0]?.timing).toBe('skipped_already_effective');
    expect(port.captureCount()).toBe(capturesAfterFirst);
  });
});

describe('createClaudeUnifiedTuiControlController — control-command echo registration (L3)', () => {
  it('reports submitted slash commands through onControlCommandTyped', async () => {
    const typed: string[] = [];
    const port = createFakeControlPort({ captures: [IDLE, IDLE, MODEL_OK, IDLE, IDLE, EFFORT_OK] });
    const controller = await controllerFor(port, {
      onControlCommandTyped: (commandText) => {
        typed.push(commandText);
      },
    });

    await controller.applyDesiredRuntimeConfig({ desired: { model: 'sonnet', reasoningEffort: 'high' } });

    expect(typed).toEqual(['/model sonnet', '/effort high']);
  });

  it('does not report a command that was never submitted (busy window)', async () => {
    const typed: string[] = [];
    const port = createFakeControlPort({ captures: [GENERATING] });
    const controller = await controllerFor(port, {
      onControlCommandTyped: (commandText) => {
        typed.push(commandText);
      },
    });

    await controller.applyDesiredRuntimeConfig({ desired: { model: 'sonnet' } });

    expect(typed).toEqual([]);
  });

  it('applies metadata-only mode changes through the generating-safe mode-cycle window', async () => {
    const GEN_ACCEPT = ['● working', '✶ Forging… (12s · esc to interrupt)', '  ⏵⏵ accept edits on (shift+tab to cycle)'].join('\n');
    const port = createFakeControlPort({ captures: [GENERATING, GEN_ACCEPT] });
    const controller = await controllerFor(port);

    const outcome = await controller.applyDesiredRuntimeConfig({
      desired: { permissionMode: 'acceptEdits' },
      reason: 'out_of_band',
    });

    expect(outcome.status).toBe('applied');
    expect(outcome.promptMayProceed).toBe(true);
    expect(outcome.changes[0]).toMatchObject({
      key: 'permissionMode',
      status: 'applied',
      timing: 'current_window',
    });
    expect(port.sentKeys).toEqual(['ShiftTab']);
  });
});

describe('createClaudeUnifiedTuiControlController — applyPermissionModeInFlight (lane Q)', () => {
  const GEN_ACCEPT = ['● working', '✶ Forging… (12s · esc to interrupt)', '  ⏵⏵ accept edits on (shift+tab to cycle)'].join('\n');
  const GEN_TRUST_PROMPT = [
    '✶ Forging… (10s · esc to interrupt)',
    'Do you trust the files in this folder?',
    '1. Yes',
  ].join('\n');

  it('applies a permission-mode delta mid-generation via verified ShiftTab (probe Q-A)', async () => {
    const port = createFakeControlPort({ captures: [GENERATING, GEN_ACCEPT] });
    const controller = await controllerFor(port);

    const outcome = await controller.applyPermissionModeInFlight({ permissionMode: 'acceptEdits' });

    expect(outcome.status).toBe('applied');
    expect(outcome.promptMayProceed).toBe(true);
    expect(outcome.changes.map((c) => c.key)).toEqual(['permissionMode']);
    expect(port.sentKeys).toEqual(['ShiftTab']);
    expect(port.sentLiteral).toHaveLength(0);
  });

  it('does not flush pending next-idle model/effort stashes mid-turn', async () => {
    const port = createFakeControlPort({ captures: [GENERATING, GEN_ACCEPT] });
    const controller = await controllerFor(port);
    controller.scheduleDesiredRuntimeConfig({ desired: { model: 'sonnet' } });

    const outcome = await controller.applyPermissionModeInFlight({ permissionMode: 'acceptEdits' });

    expect(outcome.promptMayProceed).toBe(true);
    expect(port.sentLiteral.some((text) => text.startsWith('/model'))).toBe(false);
  });

  it('reports a blocked apply on a steer-veto screen without pressing keys', async () => {
    const port = createFakeControlPort({ captures: [GEN_TRUST_PROMPT] });
    const controller = await controllerFor(port);

    const outcome = await controller.applyPermissionModeInFlight({ permissionMode: 'acceptEdits' });

    expect(outcome.promptMayProceed).toBe(false);
    expect(port.sentKeys).toHaveLength(0);
  });
});

describe('createClaudeUnifiedTuiControlController — reconcileFromStatusline (lane Y effective-truth feed)', () => {
  it('folds statusline model/effort into lastVerified without touching the mode marker', async () => {
    const port = createFakeControlPort({ captures: [IDLE] });
    const controller = await controllerFor(port);

    controller.reconcileFromStatusline({ model: 'claude-fable-5', reasoningEffort: 'high' });

    expect(controller.getLastVerifiedRuntimeConfig()).toEqual({
      model: 'claude-fable-5',
      reasoningEffort: 'high',
      modeMarker: null,
      verifiedAtMs: 1000,
    });
    // Effective-truth feed only: zero TUI bytes.
    expect(port.sentLiteral).toHaveLength(0);
    expect(port.sentKeys).toHaveLength(0);
  });

  it('short-circuits a then-matching desired change as already_effective with zero TUI bytes', async () => {
    const port = createFakeControlPort({ captures: [IDLE] });
    const controller = await controllerFor(port);
    controller.reconcileFromStatusline({ model: 'claude-fable-5', reasoningEffort: 'high' });

    const outcome = await controller.applyDesiredRuntimeConfig({
      desired: { model: 'claude-fable-5', reasoningEffort: 'high' },
      reason: 'before_prompt',
    });

    expect(outcome.status).toBe('applied');
    expect(outcome.promptMayProceed).toBe(true);
    expect(outcome.changes.map((c) => `${c.key}:${c.timing}`)).toEqual([
      'model:skipped_already_effective',
      'reasoningEffort:skipped_already_effective',
    ]);
    expect(port.sentLiteral).toHaveLength(0);
    expect(port.sentKeys).toHaveLength(0);
    expect(port.captureCount()).toBe(0);
  });

  it('ignores absent fields (haiku omits effort) and a fully-empty update is a no-op', async () => {
    const port = createFakeControlPort({ captures: [IDLE] });
    const controller = await controllerFor(port);
    controller.reconcileAfterProviderPromptSubmit({ reasoningEffort: 'high', permissionMode: 'acceptEdits' });

    controller.reconcileFromStatusline({ model: 'claude-haiku-4-5' });
    expect(controller.getLastVerifiedRuntimeConfig()).toMatchObject({
      model: 'claude-haiku-4-5',
      reasoningEffort: 'high',
      modeMarker: 'acceptEdits',
    });

    const before = controller.getLastVerifiedRuntimeConfig();
    controller.reconcileFromStatusline({});
    expect(controller.getLastVerifiedRuntimeConfig()).toEqual(before);
  });

  it('composes with a later provider prompt-submit reconcile without regressing statusline facts', async () => {
    const port = createFakeControlPort({ captures: [IDLE] });
    const controller = await controllerFor(port);

    controller.reconcileFromStatusline({ model: 'claude-fable-5', reasoningEffort: 'xhigh' });
    controller.reconcileAfterProviderPromptSubmit({ model: 'claude-fable-5', permissionMode: 'plan' });

    expect(controller.getLastVerifiedRuntimeConfig()).toMatchObject({
      model: 'claude-fable-5',
      reasoningEffort: 'xhigh',
      modeMarker: 'plan',
    });
  });
});
