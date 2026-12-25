import { recordTerminalHostKillAudit } from '@/daemon/sessionKillAudit';
import { logger } from '@/ui/logger';

import type { TerminalHostAdapter, TerminalHostHandle, TerminalHostLiveness } from '../terminalHost/_types';
import {
  defaultZellijActions,
  type ZellijCommandResult,
  type ZellijActions,
  type ZellijPane,
} from './actions';
import { resolveZellijSocketDir } from './socketDir';
import {
  inspectZellijSessionSocketPresence,
  type InspectZellijSessionSocketPresence,
} from './socketPresence';

const DEFAULT_ACTION_TIMEOUT_MS = 15_000;

function sessionEnv(baseEnv: Readonly<Record<string, string>>, sessionName: string): Readonly<Record<string, string>> {
  return {
    ...baseEnv,
    ZELLIJ_SESSION_NAME: sessionName,
  };
}

/**
 * A saved zellij handle can outlive the Happier home that created it. Its socket root is therefore
 * host identity, not a current-process setting: only a persisted, non-empty root authorizes socket
 * absence as death evidence. Legacy markers have no such proof and must remain inconclusive.
 */
function socketRootFromHandle(handle: TerminalHostHandle): string | null {
  const socketDir = typeof handle.socketDir === 'string' ? handle.socketDir.trim() : '';
  return socketDir || null;
}

function livenessEnvForHandle(
  baseEnv: Readonly<Record<string, string>>,
  handle: TerminalHostHandle,
): Readonly<Record<string, string>> {
  const socketDir = socketRootFromHandle(handle);
  return socketDir === null ? baseEnv : { ...baseEnv, ZELLIJ_SOCKET_DIR: socketDir };
}

function resolvePaneId(pane: ZellijPane): string | null {
  const value = pane.pane_id ?? pane.id;
  if (value === undefined || value === null) return null;
  return String(value);
}

function terminalPaneMatches(pane: ZellijPane, paneId: string): boolean {
  if (pane.is_plugin) return false;
  const resolvedPaneId = resolvePaneId(pane);
  return resolvedPaneId === paneId || (resolvedPaneId !== null && `terminal_${resolvedPaneId}` === paneId);
}

function isTerminalPaneAlive(pane: ZellijPane): boolean {
  if (pane.exited === true) return false;
  if (pane.is_held === true) return false;
  return true;
}

function readExpectedCommandFragments(handle: TerminalHostHandle): readonly string[] {
  const value = handle.expectedCommandFragments;
  if (!Array.isArray(value)) return [];
  return value.filter((fragment) => typeof fragment === 'string' && fragment.trim().length > 0);
}

function commandHasExpectedProofFragment(command: string, expectedCommandFragments: readonly string[]): boolean {
  const proofFragments = expectedCommandFragments.length > 2
    ? expectedCommandFragments.slice(2)
    : expectedCommandFragments.length > 1
      ? expectedCommandFragments.slice(1)
      : expectedCommandFragments;
  return proofFragments.some((fragment) => command.includes(fragment));
}

/** The one live pane that runs the command of this host: zellij may give a pane another number after its launch. */
function findRenumberedPane(
  panes: readonly ZellijPane[],
  expectedCommandFragments: readonly string[],
): ZellijPane | null {
  if (expectedCommandFragments.length === 0) return null;
  const candidates = panes.filter((pane) => !pane.is_plugin
    && isTerminalPaneAlive(pane)
    && typeof pane.terminal_command === 'string'
    && commandHasExpectedProofFragment(pane.terminal_command.trim(), expectedCommandFragments));
  return candidates.length === 1 ? candidates[0] : null;
}

function isInactiveZellijSessionError(error: unknown): boolean {
  const message = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ');
  return /\bThere is no active session\b/i.test(message)
    || /\bEXITED\b.*\battach to resurrect\b/i.test(message);
}

function isZellijMissingSessionOutput(output: string, sessionName: string): boolean {
  const normalizedOutput = output.toLowerCase();
  const normalizedSessionName = sessionName.toLowerCase();
  return normalizedOutput.includes(`no session named "${normalizedSessionName}" found`);
}

const DISPOSE_AUDIT = {
  actor: 'zellij.adapter',
  sessionId: null,
  callSite: 'integrations.zellij.adapter.dispose',
} as const;

/** Kills the session and deletes what zellij saved of it; `false` when either of them did not work. */
async function disposeZellijSession(params: Readonly<{
  actions: ZellijActions;
  zellijBinary: string;
  env: Readonly<Record<string, string>>;
  sessionName: string;
  actionTimeoutMs: number;
}>): Promise<boolean> {
  const audit = { ...DISPOSE_AUDIT, reason: 'dispose', runnerPid: process.pid };
  const warn = (action: 'kill-session' | 'delete-session'): void => {
    logger.infoFile(`[zellij teardown] ${action} failed; continuing best-effort teardown`, {
      action,
      ...audit,
      sessionName: params.sessionName,
      cleanupIncomplete: true,
    });
  };
  const runAction = async (
    action: 'kill-session' | 'delete-session',
    execute: () => Promise<ZellijCommandResult>,
  ): Promise<boolean> => {
    try {
      recordTerminalHostKillAudit({ ...audit, zellijName: params.sessionName, signal: action });
    } catch {
      warn(action);
    }
    try {
      const result = await execute();
      if (result.exitCode === 0 || isZellijMissingSessionOutput(`${result.stderr}\n${result.stdout}`, params.sessionName)) return true;
    } catch {
      // Reported below, like an exit code.
    }
    warn(action);
    return false;
  };

  const actionParams = {
    zellijBinary: params.zellijBinary,
    env: params.env,
    sessionName: params.sessionName,
    timeoutMs: params.actionTimeoutMs,
  };
  const killed = await runAction('kill-session', () => params.actions.killSession(actionParams));
  const deleted = await runAction('delete-session', () => params.actions.deleteSession(actionParams));
  return killed && deleted;
}

export function createZellijTerminalHostAdapter(params: Readonly<{
  zellijBinary: string;
  happyHomeDir: string;
  actions?: ZellijActions;
  actionTimeoutMs?: number;
  inspectSocketPresence?: InspectZellijSessionSocketPresence | undefined;
}>): TerminalHostAdapter {
  const actions = params.actions ?? defaultZellijActions;
  const inspectSocketPresence = params.inspectSocketPresence ?? inspectZellijSessionSocketPresence;
  const actionTimeoutMs = Math.max(1, Math.trunc(params.actionTimeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS));
  const env: Readonly<Record<string, string>> = {
    ZELLIJ_SOCKET_DIR: resolveZellijSocketDir(params.happyHomeDir),
  };

  async function evaluateLiveness(handle: TerminalHostHandle): Promise<TerminalHostLiveness> {
    const { paneId } = handle;
    if (!paneId) return 'dead';
    const attachedSocketDir = socketRootFromHandle(handle);
    const livenessEnv = livenessEnvForHandle(env, handle);
    // Positive death evidence, consulted BEFORE any client action. A gone zellij server leaves no
    // socket for the session; a `list-panes` client against it blocks forever (incident cmrdazlqm).
    // Socket absence is conclusive death — it both avoids the hang and lets recovery dispose the
    // husk. Presence / an unknown result falls through to the normal client probe, so
    // a wedged-but-alive host still times out into an *inconclusive* observation (never false-dead).
    const socketPresence = attachedSocketDir === null
      ? 'unknown'
      : await inspectSocketPresence({
          socketDir: attachedSocketDir,
          sessionName: handle.sessionName,
        }).catch(() => 'unknown' as const);
    if (socketPresence === 'absent') return 'dead';
    let panes: ZellijPane[];
    try {
      panes = await actions.listPanes({
        zellijBinary: params.zellijBinary,
        env: sessionEnv(livenessEnv, handle.sessionName),
        timeoutMs: actionTimeoutMs,
      });
    } catch (error) {
      return isInactiveZellijSessionError(error) ? 'dead' : 'inconclusive';
    }
    const pane = panes.find((candidate) => terminalPaneMatches(candidate, paneId))
      ?? findRenumberedPane(panes, readExpectedCommandFragments(handle));
    return pane && isTerminalPaneAlive(pane) ? 'alive' : 'dead';
  }

  return {
    kind: 'zellij',
    evaluateLiveness,
    async dispose(handle: TerminalHostHandle): Promise<void> {
      if (handle.attachMetadata.topology === 'shared') {
        const paneId = handle.paneId?.trim();
        if (!paneId) {
          throw new Error('Cannot destroy shared zellij terminal host without its owned pane id');
        }
        recordTerminalHostKillAudit({
          ...DISPOSE_AUDIT,
          reason: 'destroy-owned-host',
          runnerPid: process.pid,
          zellijName: handle.sessionName,
          signal: 'close-pane',
        });
        await actions.closePane({
          zellijBinary: params.zellijBinary,
          env: sessionEnv(env, handle.sessionName),
          paneId,
          timeoutMs: actionTimeoutMs,
        });
        return;
      }
      const isDisposed = await disposeZellijSession({
        actions,
        zellijBinary: params.zellijBinary,
        env,
        sessionName: handle.sessionName,
        actionTimeoutMs,
      });
      if (!isDisposed) {
        throw new Error(`Failed to destroy owned zellij session ${handle.sessionName}`);
      }
    },
  };
}
