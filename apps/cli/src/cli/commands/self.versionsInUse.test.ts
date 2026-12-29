import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';

import { handleSelfCliCommand } from './self';

describe('piggercode self __versions-in-use', () => {
  const envScope = createEnvKeyScope(['HOME', 'PIGGERCODE_HOME_DIR']);
  afterEach(() => envScope.restore());

  it('names the versions a running program or a setting still points to, for the desktop app that updates the command line', async () => {
    await withTempDir('piggercode-versions-in-use-', async (home) => {
      const versions = join(home, '.piggercode', 'cli', 'versions');
      for (const versionId of ['0.3.1', '0.3.2']) mkdirSync(join(versions, versionId), { recursive: true });
      mkdirSync(join(home, '.claude'));
      writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({
        statusLine: { type: 'command', command: `node '${join(versions, '0.3.1', 'package-dist', 'terminal', 'statusline', 'cliStatuslineEntrypoint.mjs')}' claude` },
      }));
      envScope.patch({ HOME: home, PIGGERCODE_HOME_DIR: join(home, '.piggercode') });
      const output = captureStdoutJsonOutput();
      try {
        const args = ['self', '__versions-in-use', '0.3.2', '0.3.1'];
        await handleSelfCliCommand({ args, rawArgv: ['piggercode', ...args], terminalRuntime: null });
        expect(output.json()).toEqual({ v: 1, ok: true, kind: 'self_versions_in_use', data: { versions: ['0.3.1'] } });
      } finally {
        output.restore();
      }
    });
  });
});
