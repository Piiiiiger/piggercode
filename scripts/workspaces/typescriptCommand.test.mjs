import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import {
  resolveTypeScriptCliPath,
  resolveTypeScriptCommandInvocation,
} from './typescriptCommand.mjs';

test('resolves the native TypeScript CLI from its exported package manifest', () => {
  const resolutions = [];
  const cliPath = resolveTypeScriptCliPath({
    cwd: '/repo/apps/cli',
    requireResolver(specifier, options) {
      resolutions.push({ specifier, options });
      return '/repo/node_modules/@typescript/native/package.json';
    },
    readFileSyncImpl(path, encoding) {
      assert.equal(path, '/repo/node_modules/@typescript/native/package.json');
      assert.equal(encoding, 'utf8');
      return JSON.stringify({ bin: { tsc: './bin/tsc' } });
    },
  });

  assert.deepEqual(resolutions, [
    {
      specifier: '@typescript/native/package.json',
      options: { paths: ['/repo/apps/cli'] },
    },
  ]);
  assert.equal(cliPath, '/repo/node_modules/@typescript/native/bin/tsc');
});

test('rejects a native TypeScript package without a tsc entrypoint', () => {
  assert.throws(
    () => resolveTypeScriptCliPath({
      cwd: '/repo',
      requireResolver: () => '/repo/node_modules/@typescript/native/package.json',
      readFileSyncImpl: () => JSON.stringify({ bin: {} }),
    }),
    /does not declare a tsc binary/i,
  );
});

test('invokes the resolved native TypeScript CLI through the managed Node executable', () => {
  const invocation = resolveTypeScriptCommandInvocation({
    cwd: '/repo/packages/protocol',
    args: ['--noEmit', '-p', 'tsconfig.json'],
    processExecPath: '/managed/node',
    requireResolver: () => '/repo/node_modules/@typescript/native/package.json',
    readFileSyncImpl: () => JSON.stringify({ bin: { tsc: './bin/tsc' } }),
  });

  assert.deepEqual(invocation, {
    command: '/managed/node',
    args: [
      '/repo/node_modules/@typescript/native/bin/tsc',
      '--noEmit',
      '-p',
      'tsconfig.json',
    ],
  });
});

const runTypeScriptCliPath = fileURLToPath(new URL('./runTypeScriptCli.mjs', import.meta.url));

/** A workspace whose compiler is `source`: `runTypeScriptCli.mjs` resolves it the way it resolves the real one. */
async function createWorkspaceWithCompiler(t, source) {
  const root = await mkdtemp(join(tmpdir(), 'piggercode-compiler-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const packageDir = join(root, 'node_modules', '@typescript', 'native');
  await mkdir(packageDir, { recursive: true });
  await writeFile(join(packageDir, 'package.json'), JSON.stringify({ name: '@typescript/native', bin: { tsc: './tsc.cjs' } }));
  await writeFile(join(packageDir, 'tsc.cjs'), source);
  return root;
}

async function waitFor(condition, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) return true;
    await delay(25);
  }
  return false;
}

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  test(`ends a compiler that ignores ${signal} when the command that started it is stopped`, {
    // Windows ends a process outright: there is no signal to pass on.
    skip: process.platform === 'win32',
  }, async (t) => {
    // The native compiler catches these signals and works on to the end of its check.
    const root = await createWorkspaceWithCompiler(t, `
      for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => {});
      require('node:fs').writeFileSync('compiler.pid', String(process.pid));
      setInterval(() => {}, 1000);
    `);
    const command = spawn(process.execPath, [runTypeScriptCliPath, '--noEmit'], { cwd: root, stdio: 'ignore' });
    const ended = new Promise((resolveEnd) => command.once('exit', (code, endedBy) => resolveEnd({ code, endedBy })));
    let compilerPid = 0;
    t.after(() => {
      command.kill('SIGKILL');
      if (compilerPid && isRunning(compilerPid)) process.kill(compilerPid, 'SIGKILL');
    });
    assert.ok(await waitFor(async () => {
      compilerPid = Number(await readFile(join(root, 'compiler.pid'), 'utf8').catch(() => ''));
      return compilerPid > 0;
    }, 10_000), 'the compiler started');

    command.kill(signal);

    assert.deepEqual(await ended, { code: null, endedBy: signal });
    assert.ok(await waitFor(() => !isRunning(compilerPid), 5_000), 'the compiler ended with it');
  });
}

test('passes the compiler exit code on', async (t) => {
  const root = await createWorkspaceWithCompiler(t, 'process.exit(process.argv.includes("--noEmit") ? 2 : 3);');
  const command = spawn(process.execPath, [runTypeScriptCliPath, '--noEmit'], { cwd: root, stdio: 'ignore' });

  assert.equal(await new Promise((resolveEnd) => command.once('exit', resolveEnd)), 2);
});

/** The running processes whose command line names `path`. */
function processesNaming(path) {
  return execFileSync('ps', ['-axwwo', 'pid=,args='], { encoding: 'utf8' })
    .split('\n')
    .filter((line) => line.includes(path))
    .map((line) => ({ pid: Number.parseInt(line, 10), args: line }));
}

test('says so when the compiler was ended from outside, as a machine without memory left does', {
  skip: process.platform === 'win32',
}, async (t) => {
  const root = await createWorkspaceWithCompiler(t, 'process.kill(process.pid, "SIGKILL");');
  const command = spawn(process.execPath, [runTypeScriptCliPath, '--noEmit'], { cwd: root, stdio: ['ignore', 'ignore', 'pipe'] });
  let said = '';
  command.stderr.on('data', (chunk) => { said += chunk; });

  assert.equal(await new Promise((resolveEnd) => command.once('close', resolveEnd)), 1);
  assert.match(said, /SIGKILL/);
});

test('refuses a Node that would leave the launcher of the compiler in between', {
  skip: process.platform === 'win32',
}, async (t) => {
  const root = await createWorkspaceWithCompiler(t, 'process.exit(0);');
  const command = spawn(process.execPath, ['--import', 'data:text/javascript,process.execve=undefined', runTypeScriptCliPath, '--noEmit'], {
    cwd: root,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let said = '';
  command.stderr.on('data', (chunk) => { said += chunk; });

  assert.equal(await new Promise((resolveEnd) => command.once('close', resolveEnd)), 1);
  assert.match(said, /Node 22\.15/);
});

test('the installed compiler ends with its command too', { skip: process.platform === 'win32' }, async (t) => {
  // Its package starts it through a launcher that replaces itself with the compiler (`process.execve`). One that
  // started the compiler as its own child instead would leave it running here.
  const project = await mkdtemp(join(tmpdir(), 'piggercode-compiler-'));
  await writeFile(join(project, 'tsconfig.json'), '{"compilerOptions":{"noEmit":true},"files":["a.ts"]}');
  await writeFile(join(project, 'a.ts'), 'export const a = 1;\n');
  const command = spawn(process.execPath, [runTypeScriptCliPath, '--watch', '-p', project], {
    cwd: fileURLToPath(new URL('.', import.meta.url)),
    stdio: 'ignore',
  });
  t.after(async () => {
    for (const { pid } of processesNaming(project)) process.kill(pid, 'SIGKILL');
    await rm(project, { recursive: true, force: true });
  });
  const compilers = () => processesNaming(project).filter(({ pid, args }) => pid !== command.pid && !args.includes('bin/tsc'));
  assert.ok(await waitFor(() => compilers().length > 0, 20_000), 'the compiler runs');

  const ended = new Promise((resolve) => command.once('exit', resolve));
  command.kill('SIGTERM');
  await ended;

  assert.deepEqual(processesNaming(project), []);
});
