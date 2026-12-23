import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const NATIVE_TYPESCRIPT_PACKAGE_JSON = '@typescript/native/package.json';
const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];

export function resolveTypeScriptCliPath({
  cwd = process.cwd(),
  requireResolver,
  readFileSyncImpl = readFileSync,
} = {}) {
  const baseDir = resolve(cwd);
  const resolver = typeof requireResolver === 'function'
    ? requireResolver
    : createRequire(import.meta.url).resolve;
  const packageJsonPath = resolver(NATIVE_TYPESCRIPT_PACKAGE_JSON, { paths: [baseDir] });
  const packageJson = JSON.parse(readFileSyncImpl(packageJsonPath, 'utf8'));
  const tscBin = packageJson?.bin?.tsc;
  if (typeof tscBin !== 'string' || !tscBin.trim()) {
    throw new Error(`${NATIVE_TYPESCRIPT_PACKAGE_JSON} does not declare a tsc binary`);
  }
  return resolve(dirname(packageJsonPath), tscBin);
}

export function resolveTypeScriptCommandInvocation({
  cwd = process.cwd(),
  args = [],
  processExecPath = process.execPath,
  requireResolver,
  readFileSyncImpl,
} = {}) {
  return {
    command: processExecPath,
    args: [
      resolveTypeScriptCliPath({ cwd, requireResolver, readFileSyncImpl }),
      ...args,
    ],
  };
}

/**
 * Runs the compiler so that it ends when this process is told to stop. The native compiler works on after SIGTERM,
 * holding all its memory, and a synchronous spawn cannot pass a stop on. So a stop kills the compiler, and the caller
 * is told (`stoppedBy`) and cleans up before it ends.
 */
export async function runTypeScriptCommand(command, args, options = {}) {
  // With it, the launcher in the compiler's package replaces itself with the compiler. Without it the launcher stays
  // in between, and a stop would end only that. (On Windows a console's Ctrl-C reaches every process by itself.)
  if (process.platform !== 'win32' && typeof process.execve !== 'function') {
    throw new Error(`Node ${process.versions.node} cannot stop the TypeScript compiler it starts: use Node 22.15 or a later 22, or 24 and up.`);
  }
  return await new Promise((resolveResult) => {
    const compiler = spawn(command, args, options);
    let stoppedBy = null;
    const stop = (signal) => {
      stoppedBy = signal;
      compiler.kill('SIGKILL');
    };
    const settle = (result) => {
      for (const signal of STOP_SIGNALS) process.off(signal, stop);
      resolveResult({ ...result, stoppedBy });
    };
    for (const signal of STOP_SIGNALS) process.on(signal, stop);
    compiler.once('error', (error) => settle({ status: null, signal: null, error }));
    compiler.once('exit', (status, signal) => settle({ status, signal }));
  });
}
