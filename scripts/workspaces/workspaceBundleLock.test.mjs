import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import { withWorkspaceBundleLock, withWorkspaceBundleLockSync } from './workspaceBundleLock.mjs';

async function waitForFile(path, { timeoutMs = 1_000 } = {}) {
  const startedAt = Date.now();
  while (!existsSync(path)) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error(`Timed out waiting for ${path}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('withWorkspaceBundleLock serializes concurrent workspace bundling through a single lock', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const events = [];
    let releaseFirst = null;

    const first = withWorkspaceBundleLock(
      async () => {
        events.push('first:start');
        await new Promise((resolve) => {
          releaseFirst = resolve;
        });
        events.push('first:end');
      },
      {
        lockPath,
        timeoutMs: 2_000,
        pollIntervalMs: 10,
        staleAfterMs: 1_000,
      },
    );

    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(events, ['first:start']);

    const second = withWorkspaceBundleLock(
      async () => {
        events.push('second:start');
      },
      {
        lockPath,
        timeoutMs: 2_000,
        pollIntervalMs: 10,
        staleAfterMs: 1_000,
      },
    );

    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(events, ['first:start']);

    releaseFirst?.();
    await Promise.all([first, second]);

    assert.deepEqual(events, ['first:start', 'first:end', 'second:start']);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('withWorkspaceBundleLock lets a child continue when its parent handed off the same lock', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-parent-held-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const events = [];

    await withWorkspaceBundleLock(
      async ({ heldLockValue }) => {
        events.push('parent:start');
        await withWorkspaceBundleLock(
          async () => {
            events.push('child:start');
          },
          {
            lockPath,
            timeoutMs: 50,
            pollIntervalMs: 10,
            staleAfterMs: 1_000,
            heldLockValue,
          },
        );
        events.push('parent:end');
      },
      {
        lockPath,
        timeoutMs: 2_000,
        pollIntervalMs: 10,
        staleAfterMs: 1_000,
      },
    );

    assert.deepEqual(events, ['parent:start', 'child:start', 'parent:end']);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('withWorkspaceBundleLock preserves same-file lock path aliases while authenticating the owner token', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-alias-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const aliasPath = join(tempRoot, 'workspace-bundling.alias.lock');

    const result = await withWorkspaceBundleLock(
      async ({ heldLockValue }) => {
        linkSync(lockPath, aliasPath);
        const lease = JSON.parse(heldLockValue);
        return await withWorkspaceBundleLock(
          async () => 'nested',
          {
            lockPath,
            heldLockValue: JSON.stringify({ ...lease, path: aliasPath }),
            timeoutMs: 50,
            pollIntervalMs: 10,
            staleAfterMs: 1_000,
          },
        );
      },
      { lockPath, timeoutMs: 2_000, pollIntervalMs: 10, staleAfterMs: 1_000 },
    );

    assert.equal(result, 'nested');
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('withWorkspaceBundleLock still blocks a foreign process without a parent handoff token', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-foreign-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');

    await assert.rejects(
      withWorkspaceBundleLock(
        async () => {
          await withWorkspaceBundleLock(
            async () => {},
            {
              lockPath,
              timeoutMs: 50,
              pollIntervalMs: 10,
              staleAfterMs: 1_000,
            },
          );
        },
        {
          lockPath,
          timeoutMs: 2_000,
          pollIntervalMs: 10,
          staleAfterMs: 1_000,
        },
      ),
      /Timed out waiting for workspace bundle lock/,
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('withWorkspaceBundleLock marks contention timeout as a retryable lock outcome', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-timeout-code-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    await withWorkspaceBundleLock(
      async () => {
        await assert.rejects(
          withWorkspaceBundleLock(
            async () => {},
            {
              lockPath,
              timeoutMs: 20,
              pollIntervalMs: 5,
              staleAfterMs: 1_000,
            },
          ),
          (error) => error?.code === 'EWORKSPACEBUNDLELOCKTIMEOUT',
        );
      },
      {
        lockPath,
        timeoutMs: 2_000,
        pollIntervalMs: 10,
        staleAfterMs: 1_000,
      },
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('withWorkspaceBundleLock still reclaims a stale dead-owner lock', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-dead-owner-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    writeFileSync(
      lockPath,
      JSON.stringify({ pid: 999_999_999, createdAtMs: Date.now(), token: 'dead-owner' }),
      'utf8',
    );

    let entered = false;
    await withWorkspaceBundleLock(
      async () => {
        entered = true;
      },
      {
        lockPath,
        timeoutMs: 2_000,
        pollIntervalMs: 10,
        staleAfterMs: 1_000,
      },
    );

    assert.equal(entered, true);
    assert.equal(existsSync(lockPath), false);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('withWorkspaceBundleLock reclaims a live reused pid whose process instance no longer matches', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-reused-pid-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    writeFileSync(
      lockPath,
      JSON.stringify({
        pid: process.pid,
        createdAtMs: Date.now(),
        token: 'stale-owner',
        processInstanceFingerprint: 'process-instance:old',
      }),
      'utf8',
    );

    let entered = false;
    await withWorkspaceBundleLock(
      async () => {
        entered = true;
      },
      {
        lockPath,
        timeoutMs: 500,
        pollIntervalMs: 10,
        staleAfterMs: 1_000,
        isRunningPidImpl: () => true,
        readProcessInstanceFingerprintImpl: () => 'process-instance:new',
      },
    );

    assert.equal(entered, true);
    assert.equal(existsSync(lockPath), false);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('withWorkspaceBundleLock does not remove a lock file that was replaced by a successor owner', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-successor-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const successorOwner = { pid: process.pid, createdAtMs: Date.now(), token: 'successor-owner' };

    await withWorkspaceBundleLock(
      async () => {
        writeFileSync(lockPath, JSON.stringify(successorOwner), 'utf8');
      },
      {
        lockPath,
        timeoutMs: 2_000,
        pollIntervalMs: 10,
        staleAfterMs: 1_000,
      },
    );

    assert.equal(existsSync(lockPath), true);
    assert.deepEqual(JSON.parse(readFileSync(lockPath, 'utf8')), successorOwner);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('withWorkspaceBundleLockSync uses the shared workspace bundle lock owner format', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-sync-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    let observedOwner = null;

    const result = withWorkspaceBundleLockSync(
      () => {
        observedOwner = JSON.parse(readFileSync(lockPath, 'utf8'));
        return 'ok';
      },
      {
        lockPath,
        timeoutMs: 2_000,
        pollIntervalMs: 10,
        staleAfterMs: 1_000,
        readProcessInstanceFingerprintImpl: () => 'test-process-instance',
      },
    );

    assert.equal(result, 'ok');
    assert.equal(observedOwner.pid, process.pid);
    assert.equal(typeof observedOwner.createdAtMs, 'number');
    assert.equal(typeof observedOwner.token, 'string');
    assert.equal(typeof observedOwner.processInstanceFingerprint, 'string');
    assert.equal(existsSync(lockPath), false);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('withWorkspaceBundleLock does not reclaim a stale lock while the owner pid is alive', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-live-stale-owner-'));
  const modulePath = fileURLToPath(new URL('./workspaceBundleLock.mjs', import.meta.url));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const activePath = join(tempRoot, 'active');
    const child = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        [
          "import { rmSync, writeFileSync } from 'node:fs';",
          `import { withWorkspaceBundleLock } from ${JSON.stringify(modulePath)};`,
          'function sleepSync(ms) {',
          '  const arr = new Int32Array(new SharedArrayBuffer(4));',
          '  Atomics.wait(arr, 0, 0, ms);',
          '}',
          'await withWorkspaceBundleLock(() => {',
          `  writeFileSync(${JSON.stringify(activePath)}, 'active', 'utf8');`,
          '  sleepSync(350);',
          `  rmSync(${JSON.stringify(activePath)}, { force: true });`,
          `}, { lockPath: ${JSON.stringify(lockPath)}, timeoutMs: 2_000, pollIntervalMs: 10, staleAfterMs: 100 });`,
          '',
        ].join('\n'),
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );

    let childStderr = '';
    child.stderr.on('data', (chunk) => {
      childStderr += String(chunk);
    });
    const childResultPromise = new Promise((resolve) => {
      child.on('close', (code, signal) => resolve({ code, signal }));
    });

    await waitForFile(activePath);

    let overlapped = false;
    await withWorkspaceBundleLock(
      async () => {
        overlapped = existsSync(activePath);
      },
      {
        lockPath,
        timeoutMs: 2_000,
        pollIntervalMs: 10,
        staleAfterMs: 100,
      },
    );

    const childResult = await childResultPromise;

    assert.deepEqual(childResult, { code: 0, signal: null }, childStderr);
    assert.equal(overlapped, false, 'expected live lock owner to keep exclusive access even when its heartbeat is stale');
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('withWorkspaceBundleLock heartbeat does not overwrite a successor lock file', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-heartbeat-successor-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const successorOwner = { pid: process.pid, createdAtMs: Date.now(), token: 'heartbeat-successor-owner' };

    await withWorkspaceBundleLock(
      async () => {
        writeFileSync(lockPath, JSON.stringify(successorOwner), 'utf8');
        await new Promise((resolve) => setTimeout(resolve, 350));
      },
      {
        lockPath,
        timeoutMs: 2_000,
        pollIntervalMs: 10,
        staleAfterMs: 1_000,
      },
    );

    assert.equal(existsSync(lockPath), true);
    assert.deepEqual(JSON.parse(readFileSync(lockPath, 'utf8')), successorOwner);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('withWorkspaceBundleLock waits instead of trusting a handoff that is not the current owner\'s', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-handoff-'));
  try {
    const lockPath = join(tempRoot, 'workspace-bundling.lock');
    const lockOptions = { lockPath, timeoutMs: 2_000, pollIntervalMs: 10, staleAfterMs: 1_000 };
    const expiredLease = await withWorkspaceBundleLock(async ({ heldLockValue }) => heldLockValue, lockOptions);

    await withWorkspaceBundleLock(async () => {
      for (const heldLockValue of [
        lockPath,
        JSON.stringify({ v: 1, path: lockPath, token: 'foreign-owner-token' }),
        expiredLease,
      ]) {
        await assert.rejects(
          withWorkspaceBundleLock(async () => 'nested', { ...lockOptions, heldLockValue, timeoutMs: 60 }),
          /Timed out waiting for workspace bundle lock/,
        );
      }
    }, lockOptions);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

function runWithPatchedFs(script) {
  // The patches must be in place before the lock module binds its fs functions, hence the own process.
  const moduleUrl = new URL('./workspaceBundleLock.mjs', import.meta.url).href;
  const result = spawnSync(
    process.execPath,
    ['--input-type=module', '--eval', `const lockModuleUrl = ${JSON.stringify(moduleUrl)};\n${script}`],
    { encoding: 'utf8', timeout: 10_000 },
  );
  assert.equal(result.status, 0, result.stderr || result.stdout);
}

test('withWorkspaceBundleLock does not delete a successor that appears while a stale lock is reclaimed', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-reclaim-race-'));
  try {
    runWithPatchedFs(`
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const lockPath = ${JSON.stringify(join(tempRoot, 'workspace-bundling.lock'))};
const staleOwner = { pid: 999_999_999, createdAtMs: Date.now() - 60_000, updatedAtMs: Date.now() - 60_000 };
const successorOwner = { pid: process.pid, createdAtMs: Date.now() + 1, updatedAtMs: Date.now() + 1 };
fs.writeFileSync(lockPath, JSON.stringify(staleOwner), 'utf8');

let replaced = false;
const installSuccessor = (path) => {
  if (String(path) !== lockPath || replaced) return;
  replaced = true;
  fs.writeFileSync(lockPath, JSON.stringify(successorOwner), 'utf8');
};
for (const name of ['renameSync', 'rmSync', 'unlinkSync']) {
  const original = fs[name];
  fs[name] = function patched(path, ...rest) {
    installSuccessor(path);
    return original.call(this, path, ...rest);
  };
}
syncBuiltinESMExports();

const { withWorkspaceBundleLock } = await import(lockModuleUrl);
let entered = false;
await assert.rejects(
  withWorkspaceBundleLock(async () => { entered = true; }, { lockPath, timeoutMs: 80, pollIntervalMs: 10, staleAfterMs: 1 }),
  /Timed out waiting for workspace bundle lock/,
);
assert.equal(replaced, true);
assert.equal(entered, false);
assert.deepEqual(JSON.parse(fs.readFileSync(lockPath, 'utf8')), successorOwner);
`);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('withWorkspaceBundleLock closes its lock file before it removes it, as Windows requires', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-bundle-lock-cleanup-'));
  try {
    runWithPatchedFs(`
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const openFdByPath = new Map();
const { openSync, closeSync, unlinkSync } = fs;
fs.openSync = function patchedOpenSync(path, ...rest) {
  const fd = openSync.call(this, path, ...rest);
  openFdByPath.set(String(path), fd);
  return fd;
};
fs.closeSync = function patchedCloseSync(fd) {
  for (const [path, openFd] of openFdByPath) if (openFd === fd) openFdByPath.delete(path);
  return closeSync.call(this, fd);
};
fs.unlinkSync = function patchedUnlinkSync(path) {
  if (openFdByPath.has(String(path))) {
    throw Object.assign(new Error('EPERM: file is in use'), { code: 'EPERM' });
  }
  return unlinkSync.call(this, path);
};
syncBuiltinESMExports();

const { withWorkspaceBundleLock } = await import(lockModuleUrl);
const options = {
  lockPath: ${JSON.stringify(join(tempRoot, 'locks', 'workspace-bundling.lock'))},
  timeoutMs: 50,
  pollIntervalMs: 5,
  staleAfterMs: 50,
};
await withWorkspaceBundleLock(async () => {}, options);
await withWorkspaceBundleLock(async () => {}, options);
`);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
