import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildConnectedServiceCredentialRecord } from '@piggercode/protocol';

import { writeExecutableShim } from '@/testkit/fs/executableShim';

import { CLAUDE_CODE_RECOMMENDED_OAUTH_SCOPE } from './nativeAuth/claudeCodeCredentialScopes';
import { materializeClaudeConnectedServiceSelection } from './materializeClaudeConnectedServiceSelection';

const ACCOUNT_API_KEY = 'sk-ant-api03-made-up-key-of-the-chosen-account';

describe('Claude selection configuration sharing', () => {
  const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  const roots: string[] = [];
  // This filesystem regression must not invoke the macOS login-keychain cleanup boundary.
  beforeEach(() => {
    if (platformDescriptor) Object.defineProperty(process, 'platform', { ...platformDescriptor, value: 'linux' });
  });
  afterEach(async () => {
    if (platformDescriptor) Object.defineProperty(process, 'platform', platformDescriptor);
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  type ServiceId = 'claude-subscription' | 'anthropic' | 'anthropic-compatible';

  async function fixture(kind: 'profile' | 'group', serviceId: ServiceId = 'claude-subscription') {
    const root = await mkdtemp(join(tmpdir(), 'happier-claude-config-sharing-'));
    roots.push(root);
    const source = join(root, 'custom-claude');
    await mkdir(join(source, 'skills', 'example'), { recursive: true });
    await writeFile(join(source, 'skills', 'example', 'SKILL.md'), 'original');
    await writeFile(join(source, 'settings.json'), '{"theme":"dark"}');
    await writeFile(join(source, 'CLAUDE.md'), 'native user instructions');
    await writeFile(join(source, '.credentials.json'), '{"ambientSecret":"must-not-import"}');
    // An account of a third-party service asks for its version.
    await writeExecutableShim({ dir: root, fileName: 'claude', contents: "#!/bin/sh\necho '2.1.358 (Claude Code)'\n" });
    const makeRecord = (accessToken = 'synthetic-access') => serviceId !== 'claude-subscription' ? buildConnectedServiceCredentialRecord({
      now: Date.now(), serviceId, profileId: 'work', kind: 'token',
      token: {
        token: ACCOUNT_API_KEY, providerAccountId: null, providerEmail: null,
        ...(serviceId === 'anthropic-compatible' ? { endpoint: { baseUrl: 'https://api.example.test/anthropic', model: 'big-model' } } : {}),
      },
    }) : buildConnectedServiceCredentialRecord({
      now: Date.now(), serviceId: 'claude-subscription', profileId: 'work', kind: 'oauth',
      expiresAt: Date.now() + 3_600_000,
      oauth: {
        accessToken, refreshToken: 'synthetic-refresh', idToken: null,
        scope: CLAUDE_CODE_RECOMMENDED_OAUTH_SCOPE, tokenType: 'Bearer',
        providerAccountId: 'work-account', providerEmail: 'work@example.test',
      },
    });
    const record = makeRecord();
    const activeServerDir = join(root, 'server');
    const accountHome = (account: string, accountServiceId: ServiceId = serviceId) => (
      join(activeServerDir, 'daemon', 'connected-services', 'homes', accountServiceId, account, 'claude', 'claude-config')
    );
    const materialize = async (
      configMode?: 'linked' | 'copied' | 'isolated',
      incomingRecord = record,
      stateMode: 'shared' | 'isolated' = 'shared',
      start: Readonly<{ configDir?: string; sessionStateMode?: 'existing' }> = {},
    ) => {
      const result = await materializeClaudeConnectedServiceSelection({
        activeServerDir, serviceId,
        record: incomingRecord, fallbackProfileId: 'work',
        selection: kind === 'group' ? {
          kind, serviceId: 'claude-subscription', groupId: 'pool', activeProfileId: 'work',
          fallbackProfileId: 'work', generation: 1, policy: {}, record: incomingRecord,
        } : { kind, serviceId, profileId: 'work', record: incomingRecord },
        processEnv: { HOME: root, PATH: root, CLAUDE_CONFIG_DIR: start.configDir ?? source },
        sessionStateMode: start.sessionStateMode,
        ...(configMode ? { accountSettings: {
          connectedServicesProviderStateSharingSettingsV1: {
            v: 1, defaults: { configMode, stateMode },
          },
        } } : {}),
      });
      expect(result?.diagnostics).toEqual([]);
      if (!result) throw new Error('Expected a materialized Claude home');
      return result.targetMaterializedRoot;
    };
    return { root, source, accountHome, materialize, makeRecord };
  }

  /** Settings that would take a session to another account or address, and what is left of them for an account. */
  const settingsOf = (name: string) => JSON.stringify({
    theme: name,
    apiKeyHelper: 'print-key',
    env: { ANTHROPIC_BASE_URL: 'https://gateway.example.test', ANTHROPIC_AUTH_TOKEN: 'other-account', KEPT: '1' },
  });
  const cleanedSettingsOf = (name: string) => ({ theme: name, env: { KEPT: '1' } });
  const readJson = async (...path: string[]) => JSON.parse(await readFile(join(...path), 'utf8'));

  /** Every kind of folder PiggerCode keeps for a Claude account: a subscription's, that of a group of them, those of a key. */
  const ACCOUNT_FOLDERS = [
    ['profile', 'claude-subscription'],
    ['group', 'claude-subscription'],
    ['profile', 'anthropic'],
    ['profile', 'anthropic-compatible'],
  ] as const;

  it.each(ACCOUNT_FOLDERS)('takes the settings from the user\'s own folder when the environment already names an account\'s (%s, %s)', async (kind, serviceId) => {
    const { root, accountHome, materialize, makeRecord } = await fixture(kind, serviceId);
    await mkdir(join(root, '.claude', 'projects'), { recursive: true });
    await writeFile(join(root, '.claude', 'settings.json'), settingsOf('own'));
    const target = await materialize('copied');
    const otherAccount = accountHome('other');
    await mkdir(otherAccount, { recursive: true });
    await symlink(otherAccount, join(root, 'linked-account'), 'dir');
    await writeFile(join(otherAccount, 'settings.json'), settingsOf('other-account'));

    for (const configDir of [target, otherAccount, join(root, 'linked-account')]) {
      await writeFile(join(target, 'settings.json'), settingsOf('earlier'));
      expect(await materialize('linked', makeRecord(), 'shared', { configDir })).toBe(target);
      expect(await readJson(target, 'settings.json')).toEqual(cleanedSettingsOf('own'));
      expect((await lstat(join(target, 'projects'))).isSymbolicLink()).toBe(true);
    }
    expect(await readFile(join(otherAccount, 'settings.json'), 'utf8')).toBe(settingsOf('other-account'));
  });

  it.each(ACCOUNT_FOLDERS)('cleans the settings a folder keeps for itself where they lie (%s, %s)', async (kind, serviceId) => {
    const { source, accountHome, materialize, makeRecord } = await fixture(kind, serviceId);
    await writeFile(join(source, 'settings.json'), settingsOf('native'));
    const target = await materialize('isolated', makeRecord(), 'isolated');
    // The group's folder is prepared from the one of its active account, which keeps its own settings too.
    const folders = [...new Set([target, accountHome('work')])];
    for (const folder of folders) {
      await writeFile(join(folder, 'settings.json'), settingsOf('private'));
      // A link an earlier version left behind.
      await symlink(join(source, 'settings.json'), join(folder, 'settings.local.json'));
    }

    await materialize('isolated', makeRecord(), 'isolated');

    for (const folder of folders) {
      expect(await readJson(folder, 'settings.json')).toEqual(cleanedSettingsOf('private'));
      await expect(lstat(join(folder, 'settings.local.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    }
    expect(await readFile(join(source, 'settings.json'), 'utf8')).toBe(settingsOf('native'));
  });

  it.each(ACCOUNT_FOLDERS)('prepares the settings and leaves the conversations as they are when they are to be found in the folder already (%s, %s)', async (kind, serviceId) => {
    const { source, materialize, makeRecord } = await fixture(kind, serviceId);
    const target = await materialize('copied', makeRecord(), 'isolated');
    await mkdir(join(source, 'projects', 'repo'), { recursive: true });
    await writeFile(join(source, 'projects', 'repo', 'native.jsonl'), '{}');
    await mkdir(join(target, 'projects', 'repo'), { recursive: true });
    await writeFile(join(target, 'projects', 'repo', 'conversation.jsonl'), '{}');
    await writeFile(join(target, 'settings.json'), settingsOf('earlier'));
    await writeFile(join(source, 'settings.json'), settingsOf('current'));
    const manifest = await readJson(target, '.happier-state-sharing.json');

    // Sharing them was chosen meanwhile: that is for the next start of its own.
    await materialize('copied', makeRecord(), 'shared', { sessionStateMode: 'existing' });

    expect(await readJson(target, 'settings.json')).toEqual(cleanedSettingsOf('current'));
    expect((await lstat(join(target, 'projects'))).isSymbolicLink()).toBe(false);
    expect(await readFile(join(target, 'projects', 'repo', 'conversation.jsonl'), 'utf8')).toBe('{}');
    await expect(lstat(join(source, 'projects', 'repo', 'conversation.jsonl'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readJson(target, '.happier-state-sharing.json')).toEqual({ ...manifest, lastSyncAtMs: expect.any(Number) });
  });

  it.each([
    ['anthropic', undefined],
    ['anthropic', 'existing'],
    ['anthropic-compatible', undefined],
  ] as const)('keeps what Claude remembers in the folder of a key, without another login, and with nothing left to ask (%s, conversations: %s)', async (serviceId, sessionStateMode) => {
    const { root, materialize, makeRecord } = await fixture('profile', serviceId);
    const target = await materialize('linked');
    const directory = process.cwd();
    const acceptedKeyEnd = ACCOUNT_API_KEY.slice(-20);
    await writeFile(join(root, '.claude.json'), JSON.stringify({
      hasCompletedOnboarding: true,
      oauthAccount: { emailAddress: 'computer@example.test' },
      primaryApiKey: 'computer-key',
      projects: { [directory]: { hasTrustDialogAccepted: true } },
    }));
    const earlierAnswers = { approved: ['the-end-of-an-older-key'], rejected: ['a-refused-key', acceptedKeyEnd] };
    await writeFile(join(target, '.claude.json'), JSON.stringify({
      numStartups: 7,
      oauthAccount: { emailAddress: 'earlier@example.test' },
      primaryApiKey: 'earlier-key',
      customApiKeyResponses: earlierAnswers,
      projects: {
        '/trusted-here': { hasTrustDialogAccepted: true },
        [directory]: { hasTrustDialogAccepted: false, allowedTools: ['Bash(ls:*)'] },
      },
    }));

    await materialize('linked', makeRecord(), 'shared', { sessionStateMode });

    expect(await readJson(target, '.claude.json')).toEqual({
      hasCompletedOnboarding: true,
      numStartups: 7,
      // Claude asks once about a key of Anthropic, never about one that comes with an address of its own.
      customApiKeyResponses: serviceId === 'anthropic'
        ? { approved: ['the-end-of-an-older-key', acceptedKeyEnd], rejected: ['a-refused-key'] }
        : earlierAnswers,
      projects: {
        '/trusted-here': { hasTrustDialogAccepted: true },
        [directory]: { hasTrustDialogAccepted: true, allowedTools: ['Bash(ls:*)'] },
      },
    });
  });

  it.each(['profile', 'group'] as const)('retains private %s state and isolated config during a genuine credential refresh', async (kind) => {
    const { materialize, makeRecord } = await fixture(kind);
    const target = await materialize('isolated', makeRecord(), 'isolated');
    const rootStat = await lstat(target);
    await writeFile(join(target, 'settings.json'), '{"theme":"private"}');
    await writeFile(join(target, 'history.jsonl'), '{"display":"private history"}\n');
    await mkdir(join(target, 'commands'), { recursive: true });
    await writeFile(join(target, 'commands', 'private.md'), '# Private command');
    await mkdir(join(target, 'projects', 'private', 'memory'), { recursive: true });
    await writeFile(join(target, 'projects', 'private', 'session.jsonl'), '{"type":"assistant","message":"private session"}\n');
    await writeFile(join(target, 'projects', 'private', 'memory', 'MEMORY.md'), '# Private memory');
    const refreshedTarget = await materialize('isolated', makeRecord('refreshed-access'), 'isolated');
    expect(refreshedTarget).toBe(target);
    expect((await lstat(target)).ino).toBe(rootStat.ino);
    expect(await readFile(join(target, 'settings.json'), 'utf8')).toBe('{"theme":"private"}');
    expect(await readFile(join(target, 'commands', 'private.md'), 'utf8')).toBe('# Private command');
    expect(await readFile(join(target, 'history.jsonl'), 'utf8')).toBe('{"display":"private history"}\n');
    expect(await readFile(join(target, 'projects', 'private', 'session.jsonl'), 'utf8')).toContain('private session');
    expect(await readFile(join(target, 'projects', 'private', 'memory', 'MEMORY.md'), 'utf8')).toBe('# Private memory');
    const credential = JSON.parse(await readFile(join(target, '.credentials.json'), 'utf8'));
    expect(credential.claudeAiOauth.accessToken).toBe('refreshed-access');
    expect(credential.claudeAiOauth).not.toHaveProperty('refreshToken');
  });

  it.each(['profile', 'group'] as const)('refreshes copied %s configuration without changing credentials or replacing the live root', async (kind) => {
    const { source, materialize } = await fixture(kind);
    const target = await materialize('copied');
    const rootStat = await lstat(target);
    await writeFile(join(target, 'local-state'), 'preserve');
    const rootConfig = JSON.parse(await readFile(join(target, '.claude.json'), 'utf8'));
    await writeFile(join(target, '.claude.json'), JSON.stringify({
      ...rootConfig,
      oauthAccount: { ...rootConfig.oauthAccount, accessToken: 'must-remove' },
      projects: { '/existing-workspace': { hasTrustDialogAccepted: true } },
      modelAccessCache: { available: ['model'] },
    }));
    await writeFile(join(source, 'skills', 'example', 'SKILL.md'), 'updated');
    await rm(join(source, 'settings.json'));
    await materialize('copied');
    expect(await readFile(join(target, 'skills', 'example', 'SKILL.md'), 'utf8')).toBe('updated');
    expect(await readFile(join(target, 'CLAUDE.md'), 'utf8')).toBe('native user instructions');
    await expect(lstat(join(target, 'settings.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await lstat(target)).ino).toBe(rootStat.ino);
    expect(await readFile(join(target, 'local-state'), 'utf8')).toBe('preserve');
    const refreshedRoot = JSON.parse(await readFile(join(target, '.claude.json'), 'utf8'));
    expect(refreshedRoot).toMatchObject({
      projects: { '/existing-workspace': { hasTrustDialogAccepted: true } },
      modelAccessCache: { available: ['model'] },
    });
    expect(refreshedRoot.oauthAccount).not.toHaveProperty('accessToken');
  });

  it.each(['profile', 'group'] as const)('reconciles an existing copied %s home to default linked configuration while keeping auth isolated', async (kind) => {
    const { source, materialize } = await fixture(kind);
    const target = await materialize();
    expect((await lstat(join(target, 'skills'))).isSymbolicLink()).toBe(true);
    await materialize('copied');
    expect((await lstat(join(target, 'skills'))).isSymbolicLink()).toBe(false);
    await writeFile(join(source, 'settings.json'), JSON.stringify({
      theme: 'dark',
      apiKeyHelper: 'print-key',
      env: { ANTHROPIC_API_KEY: 'other-account', ANTHROPIC_BASE_URL: 'https://gateway.example.test', KEPT: '1' },
    }));
    await materialize();
    expect((await lstat(join(target, 'skills'))).isSymbolicLink()).toBe(true);
    expect((await lstat(join(target, 'CLAUDE.md'))).isSymbolicLink()).toBe(true);
    // The settings are a copy of their own: without what would take the session to another account or address.
    expect((await lstat(join(target, 'settings.json'))).isSymbolicLink()).toBe(false);
    expect(JSON.parse(await readFile(join(target, 'settings.json'), 'utf8'))).toEqual({ theme: 'dark', env: { KEPT: '1' } });
    await writeFile(join(source, 'CLAUDE.md'), 'updated user instructions');
    expect(await readFile(join(target, 'CLAUDE.md'), 'utf8')).toBe('updated user instructions');
    await writeFile(join(source, 'skills', 'example', 'SKILL.md'), 'visible-without-rematerialization');
    expect(await readFile(join(target, 'skills', 'example', 'SKILL.md'), 'utf8')).toBe('visible-without-rematerialization');
    expect((await lstat(join(target, '.credentials.json'))).isSymbolicLink()).toBe(false);
    const credential = JSON.parse(await readFile(join(target, '.credentials.json'), 'utf8'));
    expect(credential.claudeAiOauth.accessToken).toBe('synthetic-access');
    expect(credential.claudeAiOauth).not.toHaveProperty('refreshToken');
    expect(credential).not.toHaveProperty('ambientSecret');
    expect((await lstat(join(target, '.claude.json'))).isSymbolicLink()).toBe(false);
  });

  it.each(['profile', 'group'] as const)('removes managed %s configuration when isolation is selected, without deleting session history', async (kind) => {
    const { materialize } = await fixture(kind);
    const target = await materialize('copied');
    await mkdir(join(target, 'projects', 'repo'), { recursive: true });
    await writeFile(join(target, 'projects', 'repo', 'session.jsonl'), 'session-history');
    await materialize('isolated');
    await expect(lstat(join(target, 'skills'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(lstat(join(target, 'settings.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(lstat(join(target, 'CLAUDE.md'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(target, 'projects', 'repo', 'session.jsonl'), 'utf8')).toBe('session-history');
    expect((await lstat(join(target, '.credentials.json'))).isFile()).toBe(true);
  });
});
