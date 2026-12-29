import assert from 'node:assert/strict';
import test from 'node:test';

import { type InventoryFile } from './collectFileInventory.ts';
import { collectPolicyFindings } from './testPolicyRules.ts';

function ruleIds(file: InventoryFile): string[] {
  return collectPolicyFindings([file]).map((finding) => finding.ruleId).sort();
}

test('focused tests and hidden skips are found in test files', () => {
  assert.deepEqual(ruleIds({
    filePath: 'apps/ui/sources/example.test.tsx',
    content: `
      const maybeIt = gate ? it : it.skip;
      it.only('focus', () => {});
    `,
  }), ['no-exclusive-tests', 'no-hidden-skip-alias']);
});

test('a condition in the declaration itself is no hidden skip', () => {
  assert.deepEqual(ruleIds({
    filePath: 'apps/cli/src/example.test.ts',
    content: "it.skipIf(process.platform === 'win32')('case', () => {});",
  }), []);
});

test('exclusive parameterized tests cannot silently reduce the selected suite', () => {
  for (const declaration of [
    "it.only.each([1])('case', () => {});",
    "it.concurrent.only('case', () => {});",
    "test.concurrent.only.each([1])('case', () => {});",
    "describe.only.each`value\n${1}`('case', () => {});",
  ]) {
    assert.deepEqual(ruleIds({ filePath: 'example.test.ts', content: declaration }), ['no-exclusive-tests']);
  }
});

test('test-policy fixture strings and comments are not executed exclusive tests', () => {
  assert.deepEqual(ruleIds({
    filePath: 'policy.test.ts',
    content: `
      const fixture = "https://example.test/ it.only('fixture', () => {})";
      // it.only('comment', () => {});
      const other = { only: () => undefined };
      other.only();
      it('ordinary', () => {});
      it.each([1])('ordinary parameterized', () => {});
      test.concurrent.each([1])('ordinary concurrent', () => {});
      describe.each\`value\n${1}\`('ordinary tagged', () => {});
    `,
  }), []);
});

test('collectPolicyFindings bans @piggercode/tests internals from non-test source', () => {
  assert.deepEqual(ruleIds({
    filePath: 'apps/ui/sources/sync/runtime.ts',
    content: "import { helper } from '@piggercode/tests/src/testkit/foo';",
  }), ['no-testkit-imports-in-runtime']);
});

test('collectPolicyFindings enforces reactive active-server reads in empty React memos', () => {
  const findings = collectPolicyFindings([
    {
      filePath: 'apps/ui/sources/components/example.tsx',
      content: `
        import React from 'react';
        import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
        export function Example() {
          return React.useMemo(() => getActiveServerSnapshot().serverUrl, []);
        }
      `,
    },
  ]);

  assert.deepEqual(findings.map((finding) => finding.ruleId), ['no-active-server-snapshot-empty-memo']);
});

test('collectPolicyFindings enforces reactive active-server reads in empty React memos for namespace imports', () => {
  const findings = collectPolicyFindings([
    {
      filePath: 'apps/ui/sources/components/example.tsx',
      content: `
        import React from 'react';
        import * as serverRuntime from '@/sync/domains/server/serverRuntime';
        export function Example() {
          return React.useMemo(() => serverRuntime.getActiveServerSnapshot().serverUrl, []);
        }
      `,
    },
  ]);

  assert.deepEqual(findings.map((finding) => finding.ruleId), ['no-active-server-snapshot-empty-memo']);
});

test('collectPolicyFindings enforces reactive active-server reads in React state initializers', () => {
  const findings = collectPolicyFindings([
    {
      filePath: 'apps/ui/sources/components/example.tsx',
      content: `
        import React from 'react';
        import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
        export function Example() {
          const [snapshot] = React.useState(() => getActiveServerSnapshot());
          return snapshot.serverUrl;
        }
      `,
    },
  ]);

  assert.deepEqual(findings.map((finding) => finding.ruleId), ['no-active-server-snapshot-state-capture']);
});

test('collectPolicyFindings enforces reactive active-server reads in React state initializers for aliased imports', () => {
  const findings = collectPolicyFindings([
    {
      filePath: 'apps/ui/sources/components/example.tsx',
      content: `
        import React from 'react';
        import { getActiveServerSnapshot as readActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
        export function Example() {
          const [snapshot] = React.useState(() => readActiveServerSnapshot());
          return snapshot.serverUrl;
        }
      `,
    },
  ]);

  assert.deepEqual(findings.map((finding) => finding.ruleId), ['no-active-server-snapshot-state-capture']);
});

test('collectPolicyFindings enforces reactive active-server reads in React refs', () => {
  const findings = collectPolicyFindings([
    {
      filePath: 'apps/ui/sources/components/example.tsx',
      content: `
        import React, { useRef } from 'react';
        import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
        export function Example() {
          const snapshotRef = useRef(getActiveServerSnapshot());
          return snapshotRef.current.serverUrl;
        }
      `,
    },
  ]);

  assert.deepEqual(findings.map((finding) => finding.ruleId), ['no-active-server-snapshot-ref-capture']);
});

test('collectPolicyFindings enforces canonical helpers for detached background spawns in test policy files', () => {
  const findings = collectPolicyFindings([
    {
      filePath: 'packages/tests/src/testkit/process/startFixture.mjs',
      content: `
        import { spawn } from 'node:child_process';
        export function startFixture() {
          const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
            detached: true,
            stdio: 'ignore',
          });
          child.unref();
          return child;
        }
      `,
    },
  ]);

  assert.deepEqual(findings.map((finding) => finding.ruleId), ['no-raw-detached-background-test-spawn']);
});

test('collectPolicyFindings ignores canonical detached test spawn helper modules', () => {
  const findings = collectPolicyFindings([
    {
      filePath: 'packages/tests/src/testkit/process/testSpawn.ts',
      content: `
        import { spawn } from 'node:child_process';
        export function spawnDetachedTestProcess(command, args = [], options = {}) {
          const child = spawn(command, args, {
            detached: true,
            stdio: 'ignore',
            ...options,
          });
          child.unref();
          return child;
        }
      `,
    },
  ]);

  assert.deepEqual(findings, []);
});

test('collectPolicyFindings ignores detached spawn calls inside nested generated fixture template strings', () => {
  const findings = collectPolicyFindings([
    {
      filePath: 'packages/cli-common/tests/example.test.mjs',
      content: `
        import { spawn } from 'node:child_process';
        const runnerScript = \`
          import { spawn } from 'node:child_process';
          const child = spawn(process.execPath, ['-e', \\\`setInterval(() => {}, 1000)\\\`], {
            detached: true,
            stdio: 'ignore',
          });
          child.unref();
        \`;
      `,
    },
  ]);

  assert.deepEqual(findings, []);
});

// A raw NUL byte in source makes Git classify the file as binary, after which recursive
// rg/grep skip it in silence -- returning exit 1 rather than any warning. Three files in
// the mention corridor became invisible to negative-requirement audits exactly this way.
// The safe spelling of a separator is the escape sequence, never the byte.
test('collectPolicyFindings bans a raw NUL byte in source', () => {
  const findings = collectPolicyFindings([
    {
      filePath: 'apps/ui/sources/sync/domains/input/compositeKey.ts',
      // The NUL sits inside a template literal on purpose: that is the shape every real
      // instance has taken, and stripStringsAndComments erases template literals -- so this
      // also pins that the rule reads the raw content and not the stripped code text.
      content: 'export const key = (a: string, b: string): string => `${a}' + String.fromCharCode(0) + '${b}`;',
    },
  ]);

  assert.deepEqual(findings.map((finding) => finding.ruleId), ['no-nul-byte-in-source']);
});

test('collectPolicyFindings accepts the escaped NUL spelling', () => {
  const findings = collectPolicyFindings([
    {
      filePath: 'apps/ui/sources/sync/domains/input/compositeKey.ts',
      content: 'export const key = (a: string, b: string): string => `${a}\\u0000${b}`;',
    },
  ]);

  assert.deepEqual(findings, []);
});
