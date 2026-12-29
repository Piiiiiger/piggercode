import { describe, expect, it, vi, beforeEach } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY } from '@/daemon/connectedServices/connectedServiceChildEnvironment';

async function withEnv(vars: Record<string, string | undefined>, fn: () => Promise<void>): Promise<void> {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }  
  try {
    await fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

describe('createCodexAcpBackend', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it(
    'signs in with the OPENAI_API_KEY the start brings',
    async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-codex-acp-auth-'));
    const agentScript = join(dir, 'fake-acp-agent.mjs');
    const wrapper = join(dir, 'codex-acp');
    try {
      writeFileSync(
        agentScript,
        `
          let authenticated = false;
          const decoder = new TextDecoder();
          let buf = '';

          function send(obj) {
            process.stdout.write(JSON.stringify(obj) + '\\n');
          }

          function ok(id, result) {
            send({ jsonrpc: '2.0', id, result });
          }

          function err(id, message) {
            send({ jsonrpc: '2.0', id, error: { code: -32000, message } });
          }

          process.stdin.on('data', (chunk) => {
            buf += decoder.decode(chunk, { stream: true });
            const lines = buf.split('\\n');
            buf = lines.pop() || '';
            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed) continue;
              let req;
              try { req = JSON.parse(trimmed); } catch { continue; }
              if (!req || typeof req !== 'object') continue;
              const id = req.id;
              const method = req.method;
              if (id === undefined || id === null || typeof method !== 'string') continue;

              if (method === 'initialize') {
                ok(id, { protocolVersion: 1, authMethods: [{ id: 'openai-api-key', name: 'Use OPENAI_API_KEY' }] });
                continue;
              }
              if (method === 'authenticate') {
                authenticated = true;
                ok(id, {});
                continue;
              }
              if (method === 'session/new') {
                if (!authenticated) return err(id, 'auth required');
                ok(id, { sessionId: 'test-session' });
                continue;
              }
              ok(id, {});
            }
          });
        `,
        'utf8',
      );

      writeFileSync(wrapper, `#!/bin/sh\n\"${process.execPath}\" \"${agentScript}\"\n`, 'utf8');
      await (await import('node:fs/promises')).chmod(wrapper, 0o755);
      await withEnv({
        PIGGERCODE_VARIANT: 'stable',
        PIGGERCODE_HOME_DIR: dir,
        CODEX_HOME: dir,
        PIGGERCODE_CODEX_ACP_BIN: wrapper,
        OPENAI_API_KEY: undefined,
      }, async () => {
        const mod = await import('./backend');
        const created = mod.createCodexAcpBackend({ cwd: dir, env: { ...process.env, OPENAI_API_KEY: 'sk-test' } });
        await expect(created.backend.startSession()).resolves.toEqual({ sessionId: 'test-session' });
        await created.backend.dispose();
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    },
    20_000,
  );

  it('starts codex-acp without the login the computer itself is set up with, and with an account only on that account', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'codex-acp-account-'));
    const envFile = join(dir, 'env.json');
    const agentScript = join(dir, 'fake-acp-agent.mjs');
    const wrapper = join(dir, 'codex-acp');
    try {
      writeFileSync(agentScript, `
        import { renameSync, writeFileSync } from 'node:fs';
        import { createInterface } from 'node:readline';
        const { OPENAI_API_KEY = null, CODEX_ACCESS_TOKEN = null, CODEX_HOME = null } = process.env;
        const started = { OPENAI_API_KEY, CODEX_ACCESS_TOKEN, CODEX_HOME, askedToSignIn: false };
        for await (const line of createInterface({ input: process.stdin })) {
          const { id, method } = JSON.parse(line);
          started.askedToSignIn ||= method === 'authenticate';
          // The test reads it while a later line may still be handled: never half a file.
          writeFileSync(${JSON.stringify(`${envFile}.next`)}, JSON.stringify(started));
          renameSync(${JSON.stringify(`${envFile}.next`)}, ${JSON.stringify(envFile)});
          const result = method === 'initialize' ? { protocolVersion: 1 } : { sessionId: 'test-session' };
          if (id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
        }
      `, 'utf8');
      writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${agentScript}"\n`, { mode: 0o755 });
      const computersLogin = { OPENAI_API_KEY: 'sk-computer', CODEX_ACCESS_TOKEN: 'computer-token' };
      const account = {
        CODEX_HOME: join(dir, 'account-home'),
        [PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{ kind: 'profile', serviceId: 'openai', profileId: 'work' }]),
      };
      await withEnv({ PIGGERCODE_HOME_DIR: dir, CODEX_HOME: dir, PIGGERCODE_CODEX_ACP_BIN: wrapper, ...computersLogin }, async () => {
        const { createCodexAcpBackend } = await import('./backend');
        const startWith = async (env?: NodeJS.ProcessEnv) => {
          const { backend } = createCodexAcpBackend({ cwd: dir, env });
          await backend.startSession();
          await backend.dispose();
          return JSON.parse(readFileSync(envFile, 'utf8'));
        };

        const itsOwnLoginOnly = { OPENAI_API_KEY: null, CODEX_ACCESS_TOKEN: null, askedToSignIn: false };
        expect(await startWith()).toMatchObject(itsOwnLoginOnly);
        // A background run gets the environment of its session, with the account on top.
        expect(await startWith({ ...process.env, ...account })).toMatchObject({ ...itsOwnLoginOnly, CODEX_HOME: account.CODEX_HOME });
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it(
    'uses scoped OPENAI_API_KEY and scoped codex-acp env instead of host process env',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'happier-codex-acp-scoped-auth-'));
      const agentScript = join(dir, 'fake-acp-agent.mjs');
      const wrapper = join(dir, 'scoped-codex-acp');
      try {
        writeFileSync(
          agentScript,
          `
            process.stdin.resume();
            setInterval(() => {}, 1000);
          `,
          'utf8',
        );

        writeFileSync(wrapper, `#!/bin/sh\n\"${process.execPath}\" \"${agentScript}\"\n`, 'utf8');
        await (await import('node:fs/promises')).chmod(wrapper, 0o755);

        await withEnv({
          PIGGERCODE_VARIANT: 'stable',
          PIGGERCODE_HOME_DIR: dir,
          CODEX_HOME: undefined,
          PIGGERCODE_CODEX_ACP_BIN: undefined,
          OPENAI_API_KEY: undefined,
        }, async () => {
          const mod = await import('./backend');
          const created = mod.createCodexAcpBackend({
            cwd: dir,
            env: {
              CODEX_HOME: dir,
              PIGGERCODE_CODEX_ACP_BIN: wrapper,
              OPENAI_API_KEY: 'scoped-openai-key',
            },
          });
          const backend = created.backend as any;
          expect(created.spawn.command).toBe(wrapper);
          expect(backend.options.authentication).toEqual({
            kind: 'static',
            methodId: 'openai-api-key',
          });
          await created.backend.dispose();
        });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    20_000,
  );

  it('prefers scoped OPENAI_API_KEY from backend env over ambient host env', async () => {
    const captured: Array<any> = [];

    await withEnv({
      PIGGERCODE_VARIANT: 'stable',
      PIGGERCODE_CODEX_ACP_BIN: '/bin/echo',
      OPENAI_API_KEY: undefined,
      CODEX_API_KEY: undefined,
    }, async () => {
      vi.doMock('@/agent/acp/AcpBackend', () => ({
        AcpBackend: class {
          constructor(opts: any) {
            captured.push(opts);
          }
        },
      }));

      const mod = await import('./backend');
      mod.createCodexAcpBackend({
        cwd: '/tmp',
        env: { OPENAI_API_KEY: 'sk-scoped' },
      });

      expect(captured).toHaveLength(1);
      expect(captured[0].authentication).toEqual({
        kind: 'static',
        methodId: 'openai-api-key',
      });
    });
  });

  it('uses codex-acp directly when it resolves from PATH', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-home-'));
    const pathDir = join(homeDir, 'bin');
    try {
      mkdirSync(pathDir, { recursive: true });
      writeFileSync(join(pathDir, 'codex-acp'), '#!/bin/sh\necho ok\n', 'utf8');
      await (await import('node:fs/promises')).chmod(join(pathDir, 'codex-acp'), 0o755);
      await withEnv({
        PIGGERCODE_VARIANT: 'stable',
        PIGGERCODE_HOME_DIR: homeDir,
        CODEX_HOME: homeDir,
        PATH: pathDir,
      }, async () => {
	        const mod = await import('./backend');
	        const created = mod.createCodexAcpBackend({ cwd: homeDir });
	        expect(created.spawn.command).toBe('codex-acp');
	        expect(created.spawn.args).toEqual([]);
	      });
	    } finally {
	      await rm(homeDir, { recursive: true, force: true });
	    }
	  });

  it('passes permission-mode-derived overrides to the codex-acp spawn spec', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-home-'));
    const pathDir = join(homeDir, 'bin');
    try {
      mkdirSync(pathDir, { recursive: true });
      writeFileSync(join(pathDir, 'codex-acp'), '#!/bin/sh\necho ok\n', 'utf8');
      await (await import('node:fs/promises')).chmod(join(pathDir, 'codex-acp'), 0o755);
      await withEnv({
        PIGGERCODE_VARIANT: 'stable',
        PIGGERCODE_HOME_DIR: homeDir,
        CODEX_HOME: homeDir,
        PATH: pathDir,
        PIGGERCODE_CODEX_ACP_CONFIG_OVERRIDES: undefined,
      }, async () => {
        const mod = await import('./backend');
	        const created = mod.createCodexAcpBackend({ cwd: homeDir, permissionMode: 'yolo' });
	        expect(created.spawn.command).toBe('codex-acp');
	        expect(created.spawn.args).toEqual([
	          '-c',
	          'approval_policy=\"never\"',
	          '-c',
	          'sandbox_mode=\"danger-full-access\"',
	        ]);
      });
    } finally {
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('uses the default init timeout when codex ACP is resolved from PATH', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-home-'));
    const captured: Array<any> = [];
    const pathDir = join(homeDir, 'bin');
    try {
      mkdirSync(pathDir, { recursive: true });
      writeFileSync(join(pathDir, 'codex-acp'), '#!/bin/sh\necho ok\n', 'utf8');
      await (await import('node:fs/promises')).chmod(join(pathDir, 'codex-acp'), 0o755);
      await withEnv({
        PIGGERCODE_VARIANT: 'stable',
        PIGGERCODE_HOME_DIR: homeDir,
        PATH: pathDir,
      }, async () => {
        vi.doMock('@/agent/acp/AcpBackend', () => ({
          AcpBackend: class {
            constructor(opts: any) {
              captured.push(opts);
            }
          },
        }));

        const mod = await import('./backend');
        mod.createCodexAcpBackend({ cwd: homeDir });

        expect(captured).toHaveLength(1);
        expect(captured[0].command).toBe('codex-acp');
        expect(captured[0].transportHandler?.getInitTimeout?.()).toBe(180_000);
      });
    } finally {
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('uses a longer init timeout when codex ACP is resolved via a direct binary path', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-home-'));
    const captured: Array<any> = [];
    const fakeBin = join(homeDir, 'codex-acp');
    try {
      writeFileSync(fakeBin, '#!/bin/sh\necho ok\n', 'utf8');
      await (await import('node:fs/promises')).chmod(fakeBin, 0o755);

      await withEnv(
        {
          PIGGERCODE_VARIANT: 'stable',
          PIGGERCODE_HOME_DIR: homeDir,
          CODEX_HOME: homeDir,
          PIGGERCODE_CODEX_ACP_BIN: fakeBin,
          PIGGERCODE_CODEX_ACP_INIT_TIMEOUT_MS: undefined,
          PIGGERCODE_CODEX_ACP_NPX_INIT_TIMEOUT_MS: undefined,
        },
        async () => {
          vi.doMock('@/agent/acp/AcpBackend', () => ({
            AcpBackend: class {
              constructor(opts: any) {
                captured.push(opts);
              }
            },
          }));

          const mod = await import('./backend');
          mod.createCodexAcpBackend({ cwd: homeDir });

          expect(captured).toHaveLength(1);
          expect(captured[0].command).toBe(fakeBin);
          expect(captured[0].transportHandler?.getInitTimeout?.()).toBe(180_000);
        },
      );
    } finally {
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('honors the npx-specific init timeout override when the spawn command is npx', async () => {
    const captured: Array<any> = [];

    await withEnv(
      {
        PIGGERCODE_CODEX_ACP_INIT_TIMEOUT_MS: undefined,
        PIGGERCODE_CODEX_ACP_NPX_INIT_TIMEOUT_MS: '240000',
      },
      async () => {
        vi.doMock('@/agent/acp/AcpBackend', () => ({
          AcpBackend: class {
            constructor(opts: any) {
              captured.push(opts);
            }
          },
        }));
        vi.doMock('@/backends/codex/acp/resolveCommand', () => ({
          resolveCodexAcpSpawn: () => ({ command: 'npx', args: ['codex-acp'] }),
        }));

        const mod = await import('./backend');
        mod.createCodexAcpBackend({ cwd: process.cwd() });

        expect(captured).toHaveLength(1);
        expect(captured[0].command).toBe('npx');
        expect(captured[0].transportHandler?.getInitTimeout?.()).toBe(240_000);
      },
    );
  });
});
