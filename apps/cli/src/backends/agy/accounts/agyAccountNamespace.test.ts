import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { hasUserNamespaces, skipWithout } from '@/testkit/machineNeeds';

import {
  AGY_LOGIN_LINK_ENV_VAR,
  agyCommandOnLogin,
  agyCredentialDir,
  agyTokenPath,
  createAgyNamespaceSupportCheck,
  isAgyLoginComplete,
  prepareAgyLoginMountPoints,
  wrapAgyLaunchInLoginNamespace,
} from './agyAccountNamespace';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'agy-ns-'));
  dirs.push(dir);
  return dir;
}

describe('wrapAgyLaunchInLoginNamespace', () => {
  it('binds only the login files, and passes the login folder and the agy command as arguments, not as script text', () => {
    const wrapped = wrapAgyLaunchInLoginNamespace({
      accountHomeDir: '/logins/b; rm -rf /',
      cli: { command: '/bin/agy', args: ['--conversation=c1', '--prompt-interactive=$(touch x)'] },
    });
    expect(wrapped.command).toBe('unshare');
    const script = wrapped.args[wrapped.args.indexOf('-c') + 1]!;
    expect(script.match(/mount --bind/g)).toHaveLength(2);
    expect(script).toContain('.gemini/antigravity-cli/antigravity-oauth-token');
    expect(script).toContain('.config/antigravity"');
    expect(script).not.toContain('rm -rf');
    expect(script).not.toContain('touch');
    expect(script).toContain('setpriv --ambient-caps=-all --inh-caps=-all -- "$@"');
    // After `sh -c <script> sh`: the login folder, then the command and its arguments untouched.
    expect(wrapped.args.slice(wrapped.args.indexOf('-c') + 2)).toEqual([
      'sh', '/logins/b; rm -rf /', '/bin/agy', '--conversation=c1', '--prompt-interactive=$(touch x)',
    ]);

    const stripped = wrapAgyLaunchInLoginNamespace({
      accountHomeDir: '/logins/b',
      cli: { command: '/bin/agy', args: [] },
      stripPwd: true,
    });
    const strippedScript = stripped.args[stripped.args.indexOf('-c') + 1]!;
    expect(strippedScript).toContain('unset PIGGERCODE_AGY_LOGIN_LINK PIGGERCODE_AGY_LOGIN_UID PWD OLDPWD');
  });
});

describe('prepareAgyLoginMountPoints', () => {
  it('creates an empty token file where the default login never signed in, and the credential folder', async () => {
    const home = await tempDir();
    await prepareAgyLoginMountPoints(home);
    expect(await readFile(agyTokenPath(home), 'utf8')).toBe('');
    expect((await stat(agyCredentialDir(home))).isDirectory()).toBe(true);
  });

  it('leaves a real token and folder alone', async () => {
    const home = await tempDir();
    await mkdir(join(home, '.gemini', 'antigravity-cli'), { recursive: true });
    await writeFile(agyTokenPath(home), 'real-token');
    await prepareAgyLoginMountPoints(home);
    expect(await readFile(agyTokenPath(home), 'utf8')).toBe('real-token');
  });
});

describe('agyCommandOnLogin', () => {
  it('lets nothing on this computer send a chosen login elsewhere or stand in for it, and leaves the default login as it is', () => {
    const routes = { CLOUD_CODE_URL: 'https://other.example.test', AGY_LLM_GATEWAY_URL: 'https://gateway.example.test', AGY_ADC_AUTH: 'true' };
    const kept = { HTTPS_PROXY: 'http://proxy.example.test:8080', AGY_LLM_GATEWAY_PROXY_URL: 'http://proxy.example.test:8081', HOME: '/home/user' };
    const envOn = (accountHomeDir: string | null) => agyCommandOnLogin({
      accountHomeDir, linkPath: null, entry: null, cli: { command: 'agy', args: [] }, env: { ...routes, ...kept },
    }).env;

    expect(envOn(null)).toEqual({ ...routes, ...kept });
    const chosen = envOn('/home/user/logins/b');
    expect(chosen).toMatchObject(kept);
    for (const name of Object.keys(routes)) expect(chosen).not.toHaveProperty(name);
  });
});

describe('isAgyLoginComplete', () => {
  it('needs a token with content and the credential folder', async () => {
    const home = await tempDir();
    expect(await isAgyLoginComplete(home)).toBe(false);
    await prepareAgyLoginMountPoints(home);
    expect(await isAgyLoginComplete(home)).toBe(false);
    await writeFile(agyTokenPath(home), 'token');
    expect(await isAgyLoginComplete(home)).toBe(true);
  });
});

describe('createAgyNamespaceSupportCheck', () => {
  it('is supported when the namespace command runs, asked once', async () => {
    let runs = 0;
    const check = createAgyNamespaceSupportCheck({ platform: 'linux', run: async () => { runs += 1; } });
    expect(await check()).toEqual({ ok: true });
    expect(await check()).toEqual({ ok: true });
    expect(runs).toBe(1);
  });

  it('asks again after a refusal: the person can lift the limit while PiggerCode runs', async () => {
    let allowed = false;
    let runs = 0;
    const check = createAgyNamespaceSupportCheck({
      platform: 'linux',
      run: async () => {
        runs += 1;
        if (!allowed) throw new Error('Operation not permitted');
      },
    });
    expect(await Promise.all([check(), check()])).toMatchObject([{ ok: false }, { ok: false }]);
    expect(runs).toBe(1);

    allowed = true;
    expect(await check()).toEqual({ ok: true });
  });

  it('names the cause when the kernel refuses, and says Linux is needed elsewhere', async () => {
    const refused = createAgyNamespaceSupportCheck({
      platform: 'linux',
      run: async () => { throw new Error('unshare: unshare failed: Operation not permitted'); },
    });
    expect(await refused()).toEqual({ ok: false, reason: 'unshare: unshare failed: Operation not permitted' });
    expect(await createAgyNamespaceSupportCheck({ platform: 'darwin' })()).toMatchObject({ ok: false });
  });
});

describe.skipIf(process.platform !== 'linux' || skipWithout({ 'user namespaces': hasUserNamespaces() }))('the namespace on this machine', () => {
  it('shows the login\'s token and credential folder to the program, and nothing else changes', async () => {
    const home = await tempDir();
    const login = await tempDir();
    await mkdir(join(login, '.gemini', 'antigravity-cli'), { recursive: true });
    await mkdir(agyCredentialDir(login), { recursive: true });
    await writeFile(agyTokenPath(login), 'login-b-token');
    await writeFile(join(agyCredentialDir(login), 'credential-user-scope'), 'b-scope');
    await prepareAgyLoginMountPoints(home);
    await writeFile(join(home, 'conversation.txt'), 'shared');
    const wrapped = wrapAgyLaunchInLoginNamespace({
      accountHomeDir: login,
      cli: {
        command: 'sh',
        args: ['-c', 'cat "$HOME/.gemini/antigravity-cli/antigravity-oauth-token" "$HOME/.config/antigravity/credential-user-scope" "$HOME/conversation.txt"'],
      },
    });
    const seen = execFileSync(wrapped.command, wrapped.args, { env: { ...process.env, HOME: home }, encoding: 'utf8' });
    expect(seen).toBe('login-b-tokenb-scopeshared');
    // Outside the namespace the real files are as they were.
    expect(await readFile(agyTokenPath(home), 'utf8')).toBe('');

    // If the login link was removed before `unshare` ran, the namespace script refuses before executing the command.
    expect(() => execFileSync(wrapped.command, wrapped.args, {
      env: { ...process.env, HOME: home, [AGY_LOGIN_LINK_ENV_VAR]: join(home, 'removed-link') },
      encoding: 'utf8',
    })).toThrow();

    // When `stripPwd` is requested on a shared/network mount, neither PWD nor OLDPWD leaks into the child environment.
    const pwdChecked = wrapAgyLaunchInLoginNamespace({
      accountHomeDir: login,
      cli: {
        command: process.execPath,
        args: ['-e', 'process.stdout.write(JSON.stringify({ pwd: process.env.PWD ?? null, oldpwd: process.env.OLDPWD ?? null }))'],
      },
      stripPwd: true,
    });
    const pwdSeen = JSON.parse(execFileSync(pwdChecked.command, pwdChecked.args, {
      env: { ...process.env, HOME: home, PWD: '/mnt/stalled-share', OLDPWD: '/mnt/prev-share' },
      encoding: 'utf8',
    })) as { pwd: string | null; oldpwd: string | null };
    expect(pwdSeen).toEqual({ pwd: null, oldpwd: null });
  });
});
