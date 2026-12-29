import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { materializeClaudeWorkspaceTrust } from './materializeClaudeWorkspaceTrust';

describe('materializeClaudeWorkspaceTrust', () => {
  it('does not treat the isolated target config root as a trust authority or replace it with inferred trust', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-claude-trust-home-'));
    const targetDir = await mkdtemp(join(tmpdir(), 'happier-claude-trust-target-'));
    const sessionDirectory = await mkdtemp(join(tmpdir(), 'happier-claude-trust-project-'));
    const existingTargetConfig = {
      oauthAccount: { accessToken: 'target-root-token-must-not-influence-trust' },
      projects: {
        [sessionDirectory]: {
          hasTrustDialogAccepted: false,
          allowedTools: ['Bash(*)'],
        },
      },
    };
    const targetConfigPath = join(targetDir, '.claude.json');
    await writeFile(targetConfigPath, `${JSON.stringify(existingTargetConfig)}\n`);

    await materializeClaudeWorkspaceTrust({
      sourceEnv: {
        CLAUDE_CONFIG_DIR: targetDir,
        HOME: homeDir,
      },
      targetDir,
      sessionDirectory,
    });

    const written = JSON.parse(await readFile(targetConfigPath, 'utf8')) as Record<string, unknown>;
    // Target-root distrust is target-owned state, not ambient authority. With no explicit ambient
    // acceptance, materialization must leave it untouched for the Trust/Exit dialog owner.
    expect(written.projects).toEqual({
      [sessionDirectory]: {
        hasTrustDialogAccepted: false,
        allowedTools: ['Bash(*)'],
      },
    });
  });

  it('does not write workspace trust when no source config carries explicit trust state', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-claude-trust-home-'));
    const targetDir = await mkdtemp(join(tmpdir(), 'happier-claude-trust-target-'));
    const sessionDirectory = await mkdtemp(join(tmpdir(), 'happier-claude-trust-project-'));

    await materializeClaudeWorkspaceTrust({
      sourceEnv: {
        HOME: homeDir,
      },
      targetDir,
      sessionDirectory,
    });

    await expect(readFile(join(targetDir, '.claude.json'), 'utf8')).rejects.toThrow();
  });

  it('respects that the user has declined to trust the folder', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-claude-trust-home-'));
    const sourceDir = await mkdtemp(join(tmpdir(), 'happier-claude-trust-source-'));
    const targetDir = await mkdtemp(join(tmpdir(), 'happier-claude-trust-target-'));
    const sessionDirectory = await mkdtemp(join(tmpdir(), 'happier-claude-trust-project-'));

    await writeFile(
      join(sourceDir, '.claude.json'),
      `${JSON.stringify({
        projects: {
          [sessionDirectory]: { hasTrustDialogAccepted: false },
        },
      })}\n`,
    );

    await materializeClaudeWorkspaceTrust({
      sourceEnv: {
        CLAUDE_CONFIG_DIR: sourceDir,
        HOME: homeDir,
      },
      targetDir,
      sessionDirectory,
    });

    await expect(readFile(join(targetDir, '.claude.json'), 'utf8')).rejects.toThrow();
  });

  it('merges the trust projection into an existing target project entry without dropping claude-written state', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-claude-trust-home-'));
    const sourceDir = await mkdtemp(join(tmpdir(), 'happier-claude-trust-source-'));
    const targetDir = await mkdtemp(join(tmpdir(), 'happier-claude-trust-target-'));
    const sessionDirectory = await mkdtemp(join(tmpdir(), 'happier-claude-trust-project-'));

    await writeFile(
      join(sourceDir, '.claude.json'),
      `${JSON.stringify({
        projects: {
          [sessionDirectory]: { hasTrustDialogAccepted: true },
        },
      })}\n`,
    );
    await writeFile(
      join(targetDir, '.claude.json'),
      `${JSON.stringify({
        projects: {
          [sessionDirectory]: {
            hasTrustDialogAccepted: false,
            allowedTools: ['Bash(ls:*)'],
            history: [{ display: 'previous prompt' }],
          },
        },
      })}\n`,
    );

    await materializeClaudeWorkspaceTrust({
      sourceEnv: {
        CLAUDE_CONFIG_DIR: sourceDir,
        HOME: homeDir,
      },
      targetDir,
      sessionDirectory,
    });

    const written = JSON.parse(await readFile(join(targetDir, '.claude.json'), 'utf8')) as Record<string, unknown>;
    expect(written.projects).toEqual({
      [sessionDirectory]: {
        hasTrustDialogAccepted: true,
        allowedTools: ['Bash(ls:*)'],
        history: [{ display: 'previous prompt' }],
      },
    });
  });

  it('takes the trust of the user\'s own Claude over, and nothing of who is signed in there', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-claude-trust-home-'));
    const sourceDir = await mkdtemp(join(tmpdir(), 'happier-claude-trust-source-'));
    const targetDir = await mkdtemp(join(tmpdir(), 'happier-claude-trust-target-'));
    const sessionDirectory = await mkdtemp(join(tmpdir(), 'happier-claude-trust-project-'));

    await writeFile(
      join(sourceDir, '.claude.json'),
      `${JSON.stringify({
        oauthAccount: {
          emailAddress: 'selected@example.test',
          displayName: 'Selected User',
          accessToken: 'must-not-copy',
          refreshToken: 'must-not-copy',
        },
        projects: {
          [sessionDirectory]: {
            hasTrustDialogAccepted: true,
            hasCompletedProjectOnboarding: true,
          },
        },
      })}\n`,
    );

    await materializeClaudeWorkspaceTrust({
      sourceEnv: {
        CLAUDE_CONFIG_DIR: sourceDir,
        HOME: homeDir,
      },
      targetDir,
      sessionDirectory,
    });

    const written = JSON.parse(await readFile(join(targetDir, '.claude.json'), 'utf8')) as Record<string, unknown>;
    expect(written).toEqual({
      projects: {
        [sessionDirectory]: {
          hasTrustDialogAccepted: true,
          hasCompletedProjectOnboarding: true,
        },
      },
    });
  });
});
