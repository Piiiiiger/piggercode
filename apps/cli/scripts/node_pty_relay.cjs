#!/usr/bin/env node

const relayRequestPrefix = '\u001ePIGGERCODE_PTY_';
const ptyBackendIds = ['node-pty', '@homebridge/node-pty-prebuilt-multiarch'];

function describeError(error) {
  return error instanceof Error ? error.message : String(error);
}

function failRelayStartup(message, errors) {
  const details = errors.length > 0 ? ` (${errors.join('; ')})` : '';
  const output = `${message}${details}`;
  process.stderr.write(`${output}\n`);
  process.exit(127);
  throw new Error(output);
}

const argv = process.argv.slice(2);
let argsKind = 'array';
if (argv[0] === '--args-kind') {
  argsKind = argv[1] || '';
  argv.splice(0, 2);
}
if (argsKind !== 'array' && argsKind !== 'string') {
  process.stderr.write('node_pty_relay: invalid args kind\n');
  process.exit(64);
}
if (argv[0] === '--') {
  argv.shift();
}

const file = argv.shift();
if (!file) {
  process.stderr.write('node_pty_relay: missing command\n');
  process.exit(64);
}
const childArgs = argsKind === 'string' ? (argv[0] || '') : argv;

const cols = Number.parseInt(process.env.PIGGERCODE_NODE_PTY_RELAY_COLS || '', 10);
const rows = Number.parseInt(process.env.PIGGERCODE_NODE_PTY_RELAY_ROWS || '', 10);

const ptyOptions = {
  name: process.env.TERM || 'xterm-256color',
  encoding: null,
  cols: Number.isFinite(cols) && cols > 1 ? cols : 120,
  rows: Number.isFinite(rows) && rows > 1 ? rows : 40,
  cwd: process.cwd(),
  env: process.env,
  useConpty: true,
  useConptyDll: true,
};

// One at a time: loading a back end this system has no build of prints its own report into the terminal.
function spawnPty(file, args, options) {
  const errors = [];
  let loaded = false;
  for (const id of ptyBackendIds) {
    try {
      const backend = require(id);
      loaded = true;
      return backend.spawn(file, args, options);
    } catch (error) {
      errors.push(`${id}: ${describeError(error)}`);
    }
  }
  failRelayStartup(loaded ? 'node_pty_relay: PTY backend spawn failed' : 'node_pty_relay: no PTY backend available', errors);
}

const pty = spawnPty(file, childArgs, ptyOptions);

let exiting = false;
let requests = '';

function forwardSignal(signal) {
  try {
    pty.kill(signal);
  } catch {
    // best effort
  }
}

function closeRelayInput() {
  process.stdin.off('data', onStdinData);
  process.stdin.off('end', onStdinEnd);
  process.stdin.pause();
  if (typeof process.stdin.destroy === 'function') {
    process.stdin.destroy();
  }
}

function requestRelayExit(exitCode) {
  if (exiting) return;
  exiting = true;
  process.exitCode = exitCode;
  closeRelayInput();
}

function markRelayError(error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  requestRelayExit(1);
  try {
    pty.kill();
  } catch {
    // best effort
  }
}

function carryOut(request) {
  const [kind, ...values] = request.slice(relayRequestPrefix.length).split(' ');
  if (request.startsWith(relayRequestPrefix) && kind === 'WRITE') {
    pty.write(Buffer.from(values[0], 'base64').toString('utf8'));
  } else if (request.startsWith(relayRequestPrefix) && (kind === 'RESIZE' || kind === 'REDRAW')) {
    try {
      if (kind === 'REDRAW') process.kill(-pty.pid, 'SIGWINCH');
      else pty.resize(Number(values[0]), Number(values[1]));
    } catch {
      // the program has just ended, which is reported next
    }
  } else {
    throw new Error('node_pty_relay: unknown request');
  }
}

process.on('SIGINT', () => forwardSignal('SIGINT'));
process.on('SIGTERM', () => forwardSignal('SIGTERM'));

function onStdinData(chunk) {
  if (exiting) return;
  try {
    const complete = (requests + String(chunk)).split('\n');
    requests = complete.pop();
    for (const request of complete) carryOut(request);
  } catch (error) {
    markRelayError(error);
  }
}

function onStdinEnd() {
  try {
    pty.kill();
  } catch {
    // best effort
  }
}

process.stdin.on('data', onStdinData);
process.stdin.on('end', onStdinEnd);

pty.onData((data) => {
  process.stdout.write(data);
});

pty.onExit((event) => {
  requestRelayExit(typeof event.exitCode === 'number' ? event.exitCode : 1);
});
