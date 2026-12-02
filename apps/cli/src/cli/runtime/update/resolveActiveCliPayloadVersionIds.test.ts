import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { resolveActiveCliPayloadVersionIds } from './resolveActiveCliPayloadVersionIds';

const dirs: string[] = [];
function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pc-active-vers-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('resolveActiveCliPayloadVersionIds', () => {
  it('detects live session processes and config-referenced versions with strict version-boundary & symlink matching', async () => {
    const root = makeDir();
    const realHappyHome = join(root, 'real-home', '.piggercode');
    const symlinkHappyHome = join(root, 'link-home');
    mkdirSync(join(root, 'real-home'), { recursive: true });

    for (const ver of ['0.3.5', '0.3.56', '0.3.58', '0.3.580', '0.3.60', '0.3.61']) {
      const distDir = join(realHappyHome, 'cli', 'versions', ver, 'package-dist');
      mkdirSync(distDir, { recursive: true });
      writeFileSync(
        join(distDir, 'index.mjs'),
        'setInterval(() => {}, 1000); process.stdout.write("READY\\n");\n',
      );
    }
    symlinkSync(realHappyHome, symlinkHappyHome);

    const userHome = join(root, 'user');
    mkdirSync(join(userHome, '.claude'), { recursive: true });
    writeFileSync(
      join(userHome, '.claude', 'settings.json'),
      JSON.stringify({
        statusLine: {
          type: 'command',
          command: `'${process.execPath}' '${join(symlinkHappyHome, 'cli', 'versions', '0.3.56', 'package-dist', 'terminal', 'statusline', 'cliStatuslineEntrypoint.mjs')}' 'claude'`,
        },
      }),
    );

    // Spawn a real child running from 0.3.58 via the symlinked home path.
    const child = spawn(
      process.execPath,
      [join(symlinkHappyHome, 'cli', 'versions', '0.3.58', 'package-dist', 'index.mjs'), 'agy', '--native-terminal'],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    );

    try {
      await new Promise<void>((resolveReady, rejectReady) => {
        child.once('error', rejectReady);
        child.stdout?.on('data', (chunk: Buffer) => {
          if (chunk.toString('utf8').includes('READY')) resolveReady();
        });
      });

      const active = await resolveActiveCliPayloadVersionIds({
        channel: 'stable',
        homeDir: userHome,
        processEnv: { ...process.env, PIGGERCODE_HOME_DIR: symlinkHappyHome },
        orderedVersionIdsNewestFirst: ['0.3.61', '0.3.60', '0.3.580', '0.3.58', '0.3.56', '0.3.5'],
      });

      expect(active).toContain('0.3.58');
      expect(active).toContain('0.3.56');
      expect(active).not.toContain('0.3.5');
      expect(active).not.toContain('0.3.580');
    } finally {
      child.kill('SIGKILL');
      await new Promise<void>((r) => child.once('close', () => r()));
    }

    const afterExit = await resolveActiveCliPayloadVersionIds({
      channel: 'stable',
      homeDir: userHome,
      processEnv: { ...process.env, PIGGERCODE_HOME_DIR: symlinkHappyHome },
      orderedVersionIdsNewestFirst: ['0.3.61', '0.3.60', '0.3.580', '0.3.58', '0.3.56', '0.3.5'],
    });
    expect(afterExit).not.toContain('0.3.58');
    expect(afterExit).toContain('0.3.56');
  });
});
