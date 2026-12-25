import { execFile, spawn } from 'node:child_process';
import { createConnection } from 'node:net';
import { basename, dirname, isAbsolute } from 'node:path';
import { promisify } from 'node:util';

import { isSupportedHerdrVersion } from './runtimeBinary';

const execFileAsync = promisify(execFile);

type JsonRecord = Record<string, unknown>;

export type HerdrPane = Readonly<{
  paneId: string;
  terminalId: string;
  workspaceId: string;
  tabId: string;
}>;

export class HerdrApiError extends Error {
  constructor(readonly code: string, message = `Herdr API request failed: ${code}`) {
    super(message);
  }
}

function record(value: unknown): JsonRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonRecord
    : null;
}

function string(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function paneFrom(value: unknown): HerdrPane {
  const pane = record(value);
  const paneId = string(pane?.pane_id);
  const terminalId = string(pane?.terminal_id);
  const workspaceId = string(pane?.workspace_id);
  const tabId = string(pane?.tab_id);
  if (!paneId || !terminalId || !workspaceId || !tabId) {
    throw new HerdrApiError('invalid_pane_response');
  }
  return { paneId, terminalId, workspaceId, tabId };
}

function encodeRequest(method: string, params: JsonRecord): string {
  return `${JSON.stringify({ id: 'happier', method, params })}\n`;
}

function request(socketPath: string, method: string, params: JsonRecord, timeoutMs: number): Promise<JsonRecord> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    socket.setEncoding('utf8');
    let settled = false;
    let buffer = '';
    const finish = (error: Error | null, result?: JsonRecord) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error) reject(error);
      else resolve(result ?? {});
    };
    socket.setTimeout(timeoutMs, () => finish(new HerdrApiError('timeout')));
    socket.on('error', () => finish(new HerdrApiError('unreachable')));
    socket.on('connect', () => {
      socket.write(encodeRequest(method, params));
    });
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      const newline = buffer.indexOf('\n');
      if (newline < 0) return;
      try {
        const response = record(JSON.parse(buffer.slice(0, newline)));
        if (!response) throw new HerdrApiError('invalid_response');
        const error = record(response.error);
        if (error) throw new HerdrApiError(string(error.code) ?? 'unknown_error');
        const result = record(response.result);
        if (!result) throw new HerdrApiError('invalid_response');
        finish(null, result);
      } catch (error) {
        finish(error instanceof Error ? error : new HerdrApiError('invalid_response'));
      }
    });
    socket.on('end', () => finish(new HerdrApiError('connection_closed')));
  });
}

export function createHerdrClient(params: Readonly<{
  binary: string;
  sessionName: string;
  socketPath?: string;
  actionTimeoutMs: number;
  startupTimeoutMs: number;
}>) {
  let socketPath: string | null = params.socketPath ?? null;

  type StartupContext = Readonly<{ env: NodeJS.ProcessEnv; socketPath: string; sessionDir: string }>;

  async function listSessions(env?: NodeJS.ProcessEnv): Promise<readonly Readonly<{ name: string; socketPath: string; sessionDir: string | null; running: boolean }>[]> {
    const { stdout } = await execFileAsync(params.binary, ['session', 'list', '--json'], {
      timeout: params.actionTimeoutMs,
      windowsHide: true,
      ...(env ? { env } : {}),
    });
    const sessions = record(JSON.parse(stdout))?.sessions;
    if (!Array.isArray(sessions)) throw new HerdrApiError('invalid_session_list');
    return sessions.map(record).flatMap((session) => {
      const name = string(session?.name);
      const path = string(session?.socket_path);
      return name && path ? [{ name, socketPath: path, sessionDir: string(session?.session_dir), running: session?.running === true }] : [];
    });
  }

  async function findSession(env?: NodeJS.ProcessEnv) {
    return (await listSessions(env)).find((session) => session.name === params.sessionName) ?? null;
  }

  async function api(method: string, values: JsonRecord = {}): Promise<JsonRecord> {
    if (!socketPath) throw new HerdrApiError('server_not_ready');
    return await request(socketPath, method, values, params.actionTimeoutMs);
  }

  async function assertServerVersion(): Promise<void> {
    const response = await api('session.snapshot');
    const version = string(record(response.snapshot)?.version);
    if (!version || !isSupportedHerdrVersion(version)) {
      throw new HerdrApiError('unsupported_server_version');
    }
  }

  async function ensureServer(): Promise<string> {
    if (params.socketPath) {
      // A selected or inherited endpoint is already scoped by its launch owner.
      // Native credential configuration can change ambient Herdr discovery roots.
      // That never authorizes substituting or starting another named server.
      await assertServerVersion();
      return params.socketPath;
    }
    return await ensureServerInContext();
  }

  async function ensureServerInContext(context?: StartupContext): Promise<string> {
    const current = await findSession(context?.env);
    if (context && (current?.socketPath !== context.socketPath || current.sessionDir !== context.sessionDir)) {
      throw new HerdrApiError('recorded_server_root_unavailable', 'The recorded Herdr namespace could not be verified. Reopen its original server before retrying attachment.');
    }
    if (current?.running) {
      socketPath = current.socketPath;
      await assertServerVersion();
      return socketPath;
    }

    const args = context || params.sessionName === 'default'
      ? ['server']
      : ['--session', params.sessionName, 'server'];
    const server = spawn(params.binary, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      ...(context ? { env: context.env } : {}),
    });
    let spawnError: Error | null = null;
    server.once('error', (error) => { spawnError = error; });
    server.unref();
    const deadline = Date.now() + params.startupTimeoutMs;
    while (Date.now() < deadline) {
      const session = await findSession(context?.env);
      if (spawnError) throw spawnError;
      if (session?.running) {
        if (context && (session.socketPath !== context.socketPath || session.sessionDir !== context.sessionDir)) {
          throw new HerdrApiError('recorded_server_endpoint_mismatch');
        }
        socketPath = session.socketPath;
        await assertServerVersion();
        return socketPath;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new HerdrApiError('server_start_timeout');
  }

  async function restoreRecordedServer(): Promise<string> {
    const recordedSocket = params.socketPath;
    const unavailable = (): never => {
      throw new HerdrApiError('recorded_server_root_unavailable', 'Cold attachment cannot locate this recorded Herdr server’s saved namespace. Reopen its original server before retrying attachment.');
    };
    if (!recordedSocket || !isAbsolute(recordedSocket) || basename(recordedSocket) !== 'herdr.sock') return unavailable();
    const sessionDir = dirname(recordedSocket);
    const configDir = params.sessionName === 'default' ? sessionDir : dirname(dirname(sessionDir));
    // Released 0.9.2 and 0.9.3 persist named state at
    // XDG_CONFIG_HOME/herdr/sessions/<name>; native inventory verifies the root.
    if (basename(configDir) !== 'herdr'
      || (params.sessionName !== 'default' && (basename(sessionDir) !== params.sessionName || basename(dirname(sessionDir)) !== 'sessions'))) return unavailable();
    return await ensureServerInContext({ socketPath: recordedSocket, sessionDir, env: {
      ...process.env, XDG_CONFIG_HOME: dirname(configDir), HERDR_SESSION: params.sessionName, HERDR_SOCKET_PATH: recordedSocket,
    } });
  }

  async function findPane(terminalId: string): Promise<HerdrPane | null> {
    const result = await api('pane.list');
    if (!Array.isArray(result.panes)) throw new HerdrApiError('invalid_pane_list');
    const pane = result.panes.map(record).find((item) => item?.terminal_id === terminalId);
    return pane ? paneFrom(pane) : null;
  }

  async function getPane(paneId: string): Promise<HerdrPane> {
    const result = await api('pane.get', { pane_id: paneId });
    return paneFrom(result.pane);
  }

  async function closePane(paneId: string): Promise<void> {
    await api('pane.close', { pane_id: paneId });
  }

  return {
    ensureServer,
    restoreRecordedServer,
    assertServerVersion,
    listSessions,
    findPane,
    getPane,
    closePane,
    request: api,
    get socketPath() { return socketPath; },
  };
}

export type HerdrClient = ReturnType<typeof createHerdrClient>;
