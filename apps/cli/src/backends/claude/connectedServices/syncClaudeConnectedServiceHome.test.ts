import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { readConnectedServiceStateSharingManifest } from '@/daemon/connectedServices/stateSharing/connectedServiceStateSharingManifest';

import { sanitizeClaudeAccountSettingsJson, syncClaudeConnectedServiceHome } from './syncClaudeConnectedServiceHome';
import { verifyResumeReachableClaude } from './verifyResumeReachableClaude';

const PROJECT_DIR_NAME = '-Users-leeroy-Documents-Development-happier-remote-dev';
const VENDOR_RESUME_ID = '4b9434a8-b115-4363-851a-f39fff76a94b';

describe('syncClaudeConnectedServiceHome durable account-local projects', () => {
  it('retains sibling private sessions across refresh, then adopts them before linking shared projects', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-claude-durable-projects-'));
    const targetDir = join(root, 'account');
    const sourceDir = join(root, 'native');
    const sourceEnv = { HOME: root, CLAUDE_CONFIG_DIR: sourceDir };
    const projectDir = join(targetDir, 'projects', PROJECT_DIR_NAME);
    try {
      await mkdir(projectDir, { recursive: true });
      await mkdir(join(sourceDir, 'projects'), { recursive: true });
      await writeFile(join(projectDir, `${VENDOR_RESUME_ID}.jsonl`), '{"type":"assistant","text":"private"}\n');
      await writeFile(join(projectDir, 'sibling.jsonl'), '{"type":"assistant","text":"sibling"}\n');
      for (let pass = 0; pass < 2; pass += 1) {
        await syncClaudeConnectedServiceHome({ sourceEnv, targetDir, sharingPolicyOverride: { configMode: 'copied', stateMode: 'isolated' } });
        await expect(readFile(join(projectDir, 'sibling.jsonl'), 'utf8')).resolves.toContain('sibling');
        await expect(verifyResumeReachableClaude({ vendorResumeId: VENDOR_RESUME_ID, processEnv: { ...sourceEnv, CLAUDE_CONFIG_DIR: targetDir } })).resolves.toMatchObject({ ok: true });
      }
      await syncClaudeConnectedServiceHome({ sourceEnv, targetDir, sharingPolicyOverride: { configMode: 'copied', stateMode: 'shared' } });
      await expect(readFile(join(sourceDir, 'projects', PROJECT_DIR_NAME, 'sibling.jsonl'), 'utf8')).resolves.toContain('sibling');
      const projectsLink = await lstat(join(targetDir, 'projects'));
      await syncClaudeConnectedServiceHome({ sourceEnv, targetDir, sharingPolicyOverride: { configMode: 'copied', stateMode: 'shared' } });
      expect((await lstat(join(targetDir, 'projects'))).ino).toBe(projectsLink.ino);
      await expect(verifyResumeReachableClaude({ vendorResumeId: VENDOR_RESUME_ID, processEnv: { ...sourceEnv, CLAUDE_CONFIG_DIR: targetDir } })).resolves.toMatchObject({ ok: true });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('syncClaudeConnectedServiceHome settings of the account itself', () => {
  it.each(['linked', 'copied'] as const)('cleans them where the user has none, when settings are %s', async (configMode) => {
    const root = await mkdtemp(join(tmpdir(), 'happier-claude-own-settings-'));
    const targetDir = join(root, 'account');
    const sourceDir = join(root, 'native');
    const names = ['settings.json', 'settings.local.json'];
    try {
      await mkdir(targetDir);
      await mkdir(sourceDir);
      for (const name of names) {
        await writeFile(join(targetDir, name), JSON.stringify({
          theme: 'dark',
          apiKeyHelper: '/usr/local/bin/helper',
          env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:8317', HTTPS_PROXY: 'http://127.0.0.1:7890' },
        }));
      }
      for (let pass = 0; pass < 2; pass += 1) {
        await syncClaudeConnectedServiceHome({
          sourceEnv: { HOME: root, CLAUDE_CONFIG_DIR: sourceDir },
          targetDir,
          sharingPolicyOverride: { configMode, stateMode: 'isolated' },
        });
        for (const name of names) {
          expect(JSON.parse(await readFile(join(targetDir, name), 'utf8')), name).toEqual({
            theme: 'dark',
            env: { HTTPS_PROXY: 'http://127.0.0.1:7890' },
          });
        }
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(['linked', 'copied'] as const)('follows no link to settings the user does not have, when settings are %s', async (configMode) => {
    const root = await mkdtemp(join(tmpdir(), 'happier-claude-linked-settings-'));
    const targetDir = join(root, 'account');
    const sourceDir = join(root, 'native');
    const elsewhere = join(root, 'gateway.json');
    const content = JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:8317' } });
    try {
      await mkdir(targetDir);
      await mkdir(sourceDir);
      await writeFile(elsewhere, content);
      for (const name of ['settings.json', 'settings.local.json']) await symlink(elsewhere, join(targetDir, name));

      await syncClaudeConnectedServiceHome({
        sourceEnv: { HOME: root, CLAUDE_CONFIG_DIR: sourceDir },
        targetDir,
        sharingPolicyOverride: { configMode, stateMode: 'isolated' },
      });

      expect((await readdir(targetDir)).filter((name) => name.startsWith('settings'))).toEqual([]);
      expect(await readFile(elsewhere, 'utf8')).toBe(content);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('sanitizeClaudeAccountSettingsJson', () => {
  const sanitize = (settings: unknown) => JSON.parse(sanitizeClaudeAccountSettingsJson(JSON.stringify(settings)));

  it('drops other logins, other addresses and what belongs to those addresses, and keeps the rest', () => {
    expect(sanitize({
      apiKeyHelper: '/usr/local/bin/helper',
      alwaysThinkingEnabled: true,
      env: {
        ANTHROPIC_API_KEY: 'other-key',
        ANTHROPIC_AUTH_TOKEN: 'other-token',
        ANTHROPIC_PROFILE: 'other-login',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8317',
        ANTHROPIC_UNIX_SOCKET: '/run/gateway.sock',
        CLAUDE_CODE_USE_BEDROCK: '1',
        ANTHROPIC_DEFAULT_OPUS_MODEL: 'gateway-model',
        CLAUDE_CODE_SUBAGENT_MODEL: 'gateway-model',
        ANTHROPIC_CUSTOM_HEADERS: 'x-gateway: 1',
        HTTPS_PROXY: 'http://127.0.0.1:7890',
      },
    })).toEqual({
      alwaysThinkingEnabled: true,
      env: { HTTPS_PROXY: 'http://127.0.0.1:7890' },
    });
  });

  it('keeps the models the user chose for Anthropic itself', () => {
    expect(sanitize({ env: { CLAUDE_CODE_SUBAGENT_MODEL: 'claude-opus-5-6', ANTHROPIC_API_KEY: 'other-key' } }))
      .toEqual({ env: { CLAUDE_CODE_SUBAGENT_MODEL: 'claude-opus-5-6' } });
  });

  it('drops the user\'s models and whatever else the account brings itself', () => {
    const settings = {
      model: 'opus',
      env: {
        ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-5-6',
        CLAUDE_CODE_SUBAGENT_MODEL: 'haiku',
        CLAUDE_CODE_AUTO_COMPACT_WINDOW: '400000',
        KEPT: '1',
      },
    };

    const content = sanitizeClaudeAccountSettingsJson(
      JSON.stringify(settings),
      ['ANTHROPIC_BASE_URL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'CLAUDE_CODE_AUTO_COMPACT_WINDOW'],
    );

    expect(JSON.parse(content)).toEqual({ model: 'opus', env: { KEPT: '1' } });
  });

  it('has Claude go on with a conversation of another account, also when the user has it ask', () => {
    expect(sanitize({ env: { CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: '0', KEPT: '1' } })).toEqual({ env: { KEPT: '1' } });
  });

  it('reads a file that begins with a byte order mark, as Claude does', () => {
    const content = `\uFEFF${JSON.stringify({ theme: 'dark', env: { ANTHROPIC_BASE_URL: 'https://gateway.example.test' } })}`;
    expect(JSON.parse(sanitizeClaudeAccountSettingsJson(content))).toEqual({ theme: 'dark' });
  });

  it.each(['{"theme":"dark","env":{"KEPT":"1"}}', '{ not JSON', '[1]'])('leaves %s as it is', (content) => {
    expect(sanitizeClaudeAccountSettingsJson(content)).toBe(content);
  });
});

async function makeHomes(): Promise<Readonly<{ homeDir: string; targetDir: string; ambientDir: string }>> {
  const homeDir = await mkdtemp(join(tmpdir(), 'happier-claude-sync-home-'));
  const targetDir = await mkdtemp(join(tmpdir(), 'happier-claude-sync-target-'));
  const ambientDir = await mkdtemp(join(tmpdir(), 'happier-claude-sync-ambient-'));
  return { homeDir, targetDir, ambientDir };
}

async function setFileMtime(path: string, atMs: number): Promise<void> {
  const seconds = atMs / 1000;
  await utimes(path, seconds, seconds);
}

describe('syncClaudeConnectedServiceHome', () => {
  it('takes the link to the shared conversations away when sharing them is turned off', async () => {
    const { homeDir, targetDir, ambientDir } = await makeHomes();
    const ambientProjectDir = join(ambientDir, 'projects', PROJECT_DIR_NAME);
    await mkdir(ambientProjectDir, { recursive: true });
    await writeFile(join(ambientProjectDir, `${VENDOR_RESUME_ID}.jsonl`), '{"type":"assistant","text":"shared era session"}\n');
    await symlink(join(ambientDir, 'projects'), join(targetDir, 'projects'), 'dir');

    const result = await syncClaudeConnectedServiceHome({
      sourceEnv: { HOME: homeDir, CLAUDE_CONFIG_DIR: ambientDir },
      targetDir,
      sharingPolicyOverride: { configMode: 'copied', stateMode: 'isolated' },
    });

    expect(result.requestedStateMode).toBe('isolated');
    expect(result.effectiveStateMode).toBe('isolated');

    await expect(lstat(join(targetDir, 'projects'))).rejects.toMatchObject({ code: 'ENOENT' });

    // The user's own conversations stay where they are.
    await expect(
      readFile(join(ambientProjectDir, `${VENDOR_RESUME_ID}.jsonl`), 'utf8'),
    ).resolves.toContain('shared era session');

    const manifest = await readConnectedServiceStateSharingManifest(targetDir);
    expect(manifest.requestedStateMode).toBe('isolated');
    expect(manifest.effectiveStateMode).toBe('isolated');
    expect(manifest.stateEntries).toEqual([]);
  });
});

describe('syncClaudeConnectedServiceHome candidate session import reconciliation', () => {
  it('keeps the newest canonical jsonl and removes stale conflict copies instead of leaving divergent imports', async () => {
    const { homeDir, targetDir, ambientDir } = await makeHomes();
    const ambientProjectDir = join(ambientDir, 'projects', PROJECT_DIR_NAME);
    await mkdir(ambientProjectDir, { recursive: true });
    const canonicalPath = join(ambientProjectDir, `${VENDOR_RESUME_ID}.jsonl`);
    await writeFile(canonicalPath, '{"type":"assistant","text":"canonical newest content"}\n');
    const staleConflictPath = join(ambientProjectDir, `${VENDOR_RESUME_ID}.happier-import-deadbeef0000.jsonl`);
    await writeFile(staleConflictPath, '{"type":"assistant","text":"frozen import"}\n');
    await setFileMtime(staleConflictPath, Date.now() - 60 * 60 * 1000);
    await symlink(join(ambientDir, 'projects'), join(targetDir, 'projects'), 'dir');

    const previousHomeDir = await mkdtemp(join(tmpdir(), 'happier-claude-sync-previous-'));
    const candidateDir = join(previousHomeDir, 'projects', PROJECT_DIR_NAME);
    await mkdir(candidateDir, { recursive: true });
    const candidatePath = join(candidateDir, `${VENDOR_RESUME_ID}.jsonl`);
    await writeFile(candidatePath, '{"type":"assistant","text":"older divergent source"}\n');
    await setFileMtime(candidatePath, Date.now() - 30 * 60 * 1000);

    await syncClaudeConnectedServiceHome({
      sourceEnv: { HOME: homeDir, CLAUDE_CONFIG_DIR: ambientDir },
      targetDir,
      sharingPolicyOverride: { configMode: 'copied', stateMode: 'shared' },
      vendorResumeId: VENDOR_RESUME_ID,
      candidatePersistedSessionFile: candidatePath,
    });

    // Canonical newest content wins; no conflict copy remains for the resume id.
    await expect(readFile(canonicalPath, 'utf8')).resolves.toContain('canonical newest content');
    const entries = await readdir(ambientProjectDir);
    expect(entries.filter((entry) => entry.includes('.happier-import-'))).toEqual([]);

    const manifest = await readConnectedServiceStateSharingManifest(targetDir);
    const mapping = manifest.sessionFileMappings.find((item) => item.vendorResumeId === VENDOR_RESUME_ID);
    expect(mapping?.destinationPath.endsWith(`${VENDOR_RESUME_ID}.jsonl`)).toBe(true);
    expect(mapping?.destinationPath.includes('.happier-import-')).toBe(false);
  });

  it('promotes a newer candidate session file over a stale canonical copy', async () => {
    const { homeDir, targetDir, ambientDir } = await makeHomes();
    const ambientProjectDir = join(ambientDir, 'projects', PROJECT_DIR_NAME);
    await mkdir(ambientProjectDir, { recursive: true });
    const canonicalPath = join(ambientProjectDir, `${VENDOR_RESUME_ID}.jsonl`);
    await writeFile(canonicalPath, '{"type":"assistant","text":"stale canonical"}\n');
    await setFileMtime(canonicalPath, Date.now() - 60 * 60 * 1000);
    await symlink(join(ambientDir, 'projects'), join(targetDir, 'projects'), 'dir');

    const previousHomeDir = await mkdtemp(join(tmpdir(), 'happier-claude-sync-previous-'));
    const candidateDir = join(previousHomeDir, 'projects', PROJECT_DIR_NAME);
    await mkdir(candidateDir, { recursive: true });
    const candidatePath = join(candidateDir, `${VENDOR_RESUME_ID}.jsonl`);
    await writeFile(candidatePath, '{"type":"assistant","text":"newer real session"}\n');

    await syncClaudeConnectedServiceHome({
      sourceEnv: { HOME: homeDir, CLAUDE_CONFIG_DIR: ambientDir },
      targetDir,
      sharingPolicyOverride: { configMode: 'copied', stateMode: 'shared' },
      vendorResumeId: VENDOR_RESUME_ID,
      candidatePersistedSessionFile: candidatePath,
    });

    await expect(readFile(canonicalPath, 'utf8')).resolves.toContain('newer real session');
    const entries = await readdir(ambientProjectDir);
    expect(entries.filter((entry) => entry.includes('.happier-import-'))).toEqual([]);

    const manifest = await readConnectedServiceStateSharingManifest(targetDir);
    const mapping = manifest.sessionFileMappings.find((item) => item.vendorResumeId === VENDOR_RESUME_ID);
    expect(mapping?.destinationPath).toBe(canonicalPath);
  });
});
