import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

const wrapperSource = readFileSync(new URL('../../apps/stack/bin/hstack-exec', import.meta.url), 'utf8');
const posixOnly = { skip: process.platform === 'win32' };

function setup(t, { siblingSource, executable = true } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hstack-sibling-exec-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, 'workspace with spaces', '0.2');
  const wrapper = join(repo, 'apps/stack/bin/hstack-exec');
  const cwd = join(repo, 'packages', 'nested directory');
  mkdirSync(dirname(wrapper), { recursive: true });
  mkdirSync(cwd, { recursive: true });
  writeFileSync(wrapper, wrapperSource, { mode: 0o755 });
  if (siblingSource) {
    const sibling = join(root, 'workspace with spaces', '0.3/apps/stack/bin/hstack-exec');
    mkdirSync(dirname(sibling), { recursive: true });
    writeFileSync(sibling, siblingSource, { mode: 0o755 });
    chmodSync(sibling, executable ? 0o755 : 0o644);
  }
  // No executable discovery dependencies may be needed for local execution.
  const env = { ...process.env, PATH: '', PIGGERCODE_ROUTED_EXECUTOR: '' };
  return { wrapper, repo, cwd, env };
}

function run({ wrapper, cwd, env }, args, input) {
  return spawnSync(wrapper, args, { cwd, env, input, encoding: 'utf8' });
}

test('without a sibling executor preserves local cwd, literal args, stdin, streams and exit', posixOnly, (t) => {
  const fixture = setup(t);
  const args = ['space value', '$(touch should-not-exist)', 'quote"value', ''];
  const result = run(fixture, [
    '--', '/bin/sh', '-c', 'printf "%s\\0" "$PWD" "$@"; IFS= read -r line; printf "%s" "$line"; printf "local stderr" >&2; exit 37',
    'payload', ...args,
  ], 'input value\n');
  assert.equal(result.status, 37);
  assert.equal(result.signal, null);
  assert.equal(result.stdout, [fixture.cwd, ...args].join('\0') + '\0input value');
  assert.equal(result.stderr, 'local stderr');
});

test('disabled routing and a non-executable sibling preserve local execution', posixOnly, (t) => {
  const siblingSource = '#!/bin/sh\nprintf "unexpected delegation"\nexit 88\n';
  for (const disabled of ['0', 'off', 'false', 'disabled']) {
    const fixture = setup(t, { siblingSource });
    fixture.env.PIGGERCODE_ROUTED_EXECUTOR = disabled;
    const result = run(fixture, ['/bin/sh', '-c', 'printf local; exit 23']);
    assert.equal(result.status, 23, disabled);
    assert.equal(result.stdout, 'local', disabled);
  }
  const fixture = setup(t, { siblingSource, executable: false });
  const result = run(fixture, ['--', '/bin/sh', '-c', 'printf local; exit 23']);
  assert.equal(result.status, 23);
  assert.equal(result.stdout, 'local');
});

test('usable sibling receives the absolute source repo before unchanged args and retains cwd and exit', posixOnly, (t) => {
  // The sibling executor is an OS boundary; its actual routing policy belongs to 0.3.
  const fixture = setup(t, {
    siblingSource: '#!/bin/sh\nprintf "%s\\0" "$PWD" "$@"\nprintf "delegate stderr" >&2\nexit 29\n',
  });
  const args = ['--target=worker', '--', '/bin/sh', 'literal space', '$(false)', 'quote"value', '', 'line\nbreak'];
  const result = run(fixture, args);
  assert.equal(result.status, 29);
  assert.equal(result.stdout, [fixture.cwd, `--repo=${fixture.repo}`, ...args].join('\0') + '\0');
  assert.equal(result.stderr, 'delegate stderr');
});

test('local and delegated commands retain native signal termination through exec', posixOnly, (t) => {
  const local = setup(t);
  const localResult = run(local, ['--', '/bin/sh', '-c', 'kill -TERM $$']);
  assert.equal(localResult.signal, 'SIGTERM');
  const delegated = setup(t, { siblingSource: '#!/bin/sh\nkill -TERM $$\n' });
  const delegatedResult = run(delegated, ['--', '/bin/sh', '-c', 'exit 0']);
  assert.equal(delegatedResult.signal, 'SIGTERM');
});
