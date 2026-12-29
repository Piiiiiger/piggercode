import { spawn as spawnChildProcess, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { accessSync, constants as fsConstants } from 'node:fs';
import { delimiter, join } from 'node:path';

import type { PtyProvider, PtySpawnParams } from './ptyProvider';
import { createRelayPtyProcess } from './relayPtyProcess';

type PythonSpawnProcess = (
  command: string,
  args: readonly string[],
  options: Readonly<{
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    stdio: 'pipe';
  }>,
) => ChildProcessWithoutNullStreams;

const PYTHON_PTY_RELAY_SOURCE = String.raw`
import base64, fcntl, os, pty, select, signal, struct, subprocess, sys, termios

argv = sys.argv[1:]
if argv and argv[0] == '--':
    argv = argv[1:]
if not argv:
    raise SystemExit(64)

def _read_dimension_env(name):
    raw = os.environ.get(name, '')
    try:
        value = int(raw)
    except ValueError:
        return None
    return value if value > 1 else None

master_fd, slave_fd = pty.openpty()

def _apply_initial_window_size():
    cols = _read_dimension_env('PIGGERCODE_PYTHON_PTY_RELAY_COLS')
    rows = _read_dimension_env('PIGGERCODE_PYTHON_PTY_RELAY_ROWS')
    if cols is None and rows is None:
        return
    try:
        fcntl.ioctl(slave_fd, termios.TIOCSWINSZ, struct.pack('HHHH', rows or 24, cols or 80, 0, 0))
    except OSError:
        pass

_apply_initial_window_size()

def _configure_child_terminal():
    os.setsid()
    try:
        fcntl.ioctl(slave_fd, termios.TIOCSCTTY, 0)
    except OSError:
        pass
    try:
        os.tcsetpgrp(slave_fd, os.getpgrp())
    except OSError:
        pass

child = subprocess.Popen(argv, stdin=slave_fd, stdout=slave_fd, stderr=slave_fd, close_fds=True, preexec_fn=_configure_child_terminal)
os.close(slave_fd)

def _forward(sig, _frame):
    try:
        child.send_signal(sig)
    except ProcessLookupError:
        pass

for maybe_sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
    signal.signal(maybe_sig, _forward)

stdin_fd = sys.stdin.fileno()
stdout_fd = sys.stdout.fileno()

# The program may be busy writing while it is typed to: input waits here instead of holding up its output.
os.set_blocking(master_fd, False)
typed = bytearray()
request_prefix = b'\x1ePIGGERCODE_PTY_'
requests = b''

def _carry_out(request):
    kind, _, value = request[len(request_prefix):].partition(b' ')
    if request.startswith(request_prefix) and kind == b'WRITE':
        typed.extend(base64.b64decode(value))
    elif request.startswith(request_prefix) and kind in (b'RESIZE', b'REDRAW'):
        try:
            if kind == b'REDRAW':
                os.killpg(child.pid, signal.SIGWINCH)
            else:
                cols, rows = (int(size) for size in value.split())
                fcntl.ioctl(master_fd, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
        except OSError:
            pass  # the program has just ended, which is reported next
    else:
        raise SystemExit('python_pty_relay: unknown request')

def _write_all(fd, data):
    offset = 0
    while offset < len(data):
        try:
            written = os.write(fd, data[offset:])
        except InterruptedError:
            continue
        if written <= 0:
            raise OSError('short write')
        offset += written

def _terminate_child():
    if child.poll() is None:
        try:
            child.terminate()
        except ProcessLookupError:
            pass

while True:
    watched = [master_fd]
    if child.poll() is None:
        watched.append(stdin_fd)
    readable, writable, _ = select.select(watched, [master_fd] if typed else [], [], 0.05)

    if writable:
        try:
            del typed[:os.write(master_fd, typed[:65536])]
        except BlockingIOError:
            pass
        except OSError:
            typed.clear()

    if master_fd in readable:
        try:
            data = os.read(master_fd, 65536)
        except OSError:
            data = b''
        if data:
            _write_all(stdout_fd, data)
        elif child.poll() is not None:
            break

    if stdin_fd in readable:
        try:
            data = os.read(stdin_fd, 65536)
        except OSError:
            data = b''
        if not data:
            _terminate_child()
            break
        *complete, requests = (requests + data).split(b'\n')
        for request in complete:
            _carry_out(request)

    if child.poll() is not None and master_fd not in readable:
        try:
            while True:
                data = os.read(master_fd, 65536)
                if not data:
                    break
                _write_all(stdout_fd, data)
        except OSError:
            pass
        break

try:
    raise SystemExit(child.wait(timeout=2))
except subprocess.TimeoutExpired:
    try:
        child.kill()
    except ProcessLookupError:
        pass
    raise SystemExit(child.wait())
`.trim();

function normalizeNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function canExecute(path: string): boolean {
  try {
    accessSync(path, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function readAppleDeveloperDir(): string | null {
  const answer = spawnSync('/usr/bin/xcode-select', ['-p'], { encoding: 'utf8' });
  return answer.status === 0 ? normalizeNonEmptyString(answer.stdout) : null;
}

function resolveCommandOnPath(command: string, env: NodeJS.ProcessEnv, runs: (path: string) => boolean): string | null {
  const pathValue = normalizeNonEmptyString(env.PATH);
  if (!pathValue) return null;
  for (const segment of pathValue.split(delimiter)) {
    const baseDir = segment.trim();
    if (!baseDir) continue;
    const candidate = join(baseDir, command);
    if (runs(candidate)) {
      return candidate;
    }
  }
  return null;
}

function normalizeArgs(args: string[] | string): string[] {
  return Array.isArray(args) ? [...args] : [String(args)];
}

function normalizeDimensionEnvValue(value: unknown): string | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 1
    ? String(Math.trunc(value))
    : undefined;
}

function buildPythonRelayEnv(params: Readonly<{
  baseEnv?: NodeJS.ProcessEnv;
  name?: string;
  cols?: number;
  rows?: number;
}>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...(params.baseEnv ?? {}) };
  if (params.name) env.TERM = params.name;
  const cols = normalizeDimensionEnvValue(params.cols);
  const rows = normalizeDimensionEnvValue(params.rows);
  if (cols !== undefined) env.PIGGERCODE_PYTHON_PTY_RELAY_COLS = cols;
  if (rows !== undefined) env.PIGGERCODE_PYTHON_PTY_RELAY_ROWS = rows;
  return env;
}

export function buildPythonPtyRelaySpawnCommand(params: Readonly<{
  pythonExecutable: string;
  file: string;
  args: string[] | string;
}>): Readonly<{ command: string; args: readonly string[] }> {
  return {
    command: params.pythonExecutable,
    args: ['-u', '-c', PYTHON_PTY_RELAY_SOURCE, '--', params.file, ...normalizeArgs(params.args)],
  };
}

export function resolvePythonPtyRelayExecutable(params?: Readonly<{
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  explicitExecutable?: string | null;
  appleStandIn?: string;
  readAppleDeveloperDir?: () => string | null;
}>): string | null {
  const platform = params?.platform ?? process.platform;
  if (platform === 'win32') return null;

  const explicitExecutable = normalizeNonEmptyString(params?.explicitExecutable)
    ?? normalizeNonEmptyString(params?.env?.PIGGERCODE_DAEMON_TERMINAL_PYTHON);
  if (explicitExecutable) {
    return explicitExecutable;
  }

  // macOS has a `python3` of its own even without a Python: it stands in for the one in Apple's developer tools and,
  // while those are missing, only opens a window that offers to install them.
  const appleStandIn = params?.appleStandIn ?? '/usr/bin/python3';
  const runs = (path: string): boolean => {
    if (!canExecute(path)) return false;
    if (platform !== 'darwin' || path !== appleStandIn) return true;
    const developerDir = (params?.readAppleDeveloperDir ?? readAppleDeveloperDir)();
    return developerDir !== null && canExecute(join(developerDir, 'usr', 'bin', 'python3'));
  };
  const env = params?.env ?? process.env;
  return resolveCommandOnPath('python3', env, runs);
}

export function createPythonPtyRelayProvider(params?: Readonly<{
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  pythonExecutable?: string | null;
  spawnProcess?: PythonSpawnProcess;
}>): PtyProvider | null {
  const platform = params?.platform ?? process.platform;
  const pythonExecutable = resolvePythonPtyRelayExecutable({
    env: params?.env ?? process.env,
    platform,
    explicitExecutable: params?.pythonExecutable,
  });
  if (!pythonExecutable) return null;

  const spawnProcess = params?.spawnProcess ?? spawnChildProcess;

  return {
    spawn: (spawnParams: PtySpawnParams) => {
      const invocation = buildPythonPtyRelaySpawnCommand({
        pythonExecutable,
        file: spawnParams.file,
        args: spawnParams.args,
      });
      const child = spawnProcess(invocation.command, invocation.args, {
        cwd: spawnParams.options.cwd,
        env: buildPythonRelayEnv({
          baseEnv: spawnParams.options.env ?? params?.env ?? process.env,
          name: spawnParams.options.name,
          cols: spawnParams.options.cols,
          rows: spawnParams.options.rows,
        }),
        stdio: 'pipe',
      });
      return createRelayPtyProcess(child, { redraws: true });
    },
  };
}
