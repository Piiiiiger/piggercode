import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ConnectedServiceBindingsV1 } from '@piggercode/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { hasClaudeConversationBegun } from './hasClaudeConversationBegun';

const SHOWN = 'c-shown';
const summary = { text: 'Fix login', updatedAt: 1 };
const titleOf = (sessionId: string) => ({
  summary, providerSessionInfoV1: { v: 1, provider: 'claude', sessionId, observedAt: 1, title: 'Fix login' },
});

describe('hasClaudeConversationBegun', () => {
  let root = '';
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'claude-begun-'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const hasBegun = async (params: Readonly<{
    metadata?: Record<string, unknown>;
    bindingsByServiceId?: ConnectedServiceBindingsV1['bindingsByServiceId'];
  }>) => await hasClaudeConversationBegun({
    conversationId: SHOWN,
    workingDirectory: join(root, 'repo'),
    metadata: { claudeSessionId: SHOWN, ...params.metadata },
    connectedServices: { v: 1, bindingsByServiceId: params.bindingsByServiceId ?? {} },
    activeServerDir: root,
    processEnv: { CLAUDE_CONFIG_DIR: join(root, 'own') },
  });

  it.each([
    ['the computer', 'own', {}],
    ['a subscription', 'daemon/connected-services/homes/claude-subscription/work/claude/claude-config', {
      'claude-subscription': { source: 'connected', selection: 'profile', profileId: 'work' },
    }],
    ['an account group', 'daemon/connected-services/homes/claude-subscription/__groups/team/claude/claude-config', {
      'claude-subscription': { source: 'connected', selection: 'group', groupId: 'team', profileId: 'work' },
    }],
    ['an API key', 'daemon/connected-services/homes/anthropic/key/claude/claude-config', {
      anthropic: { source: 'connected', selection: 'profile', profileId: 'key' },
    }],
  ] as const)('finds the conversation in the folder of %s', async (_whose, configDir, bindingsByServiceId) => {
    expect(await hasBegun({ bindingsByServiceId })).toBe(false);

    const project = join(root, configDir, 'projects', 'any-folder');
    await mkdir(project, { recursive: true });
    await writeFile(join(project, `${SHOWN}.jsonl`), '{}\n');
    expect(await hasBegun({ bindingsByServiceId })).toBe(true);
  });

  it.each([
    ['its own title', titleOf(SHOWN), true],
    ['the title of the conversation before', titleOf('c-before'), false],
    ['a title from before anything said whose it is', { summary }, true],
    ['no title', {}, false],
  ])('goes by the title where Claude keeps no file: %s', async (_title, metadata, begun) => {
    expect(await hasBegun({ metadata })).toBe(begun);
  });
});
