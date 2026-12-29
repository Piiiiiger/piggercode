import type { ConnectedServiceStateSharingDescriptor } from '@/backends/types';

export const codexConnectedServiceStateSharingDescriptor = {
  providerId: 'codex',
  config: {
    entries: [
      { path: 'config.toml', mode: 'force_copied' },
      { path: 'environments.toml', mode: 'linked_or_copied' },
      { path: 'hooks.json', mode: 'force_copied' },
      { path: 'AGENTS.md', mode: 'linked_or_copied' },
      { path: 'AGENTS.override.md', mode: 'linked_or_copied' },
      { path: 'instructions.md', mode: 'linked_or_copied' },
      { path: 'prompts', mode: 'linked_or_copied' },
      { path: 'agents', mode: 'linked_or_copied' },
      { path: 'skills', mode: 'linked_or_copied' },
      { path: 'plugins', mode: 'linked_or_copied' },
      { path: 'rules', mode: 'linked_or_copied' },
    ],
  },
  state: {
    supported: true,
    entries: [
      'sessions',
      'archived_sessions',
      // Codex lets one process at a time write a conversation, by a lock in here. Accounts share the conversations.
      'thread-writer-locks',
      'session_index.jsonl',
      'history.jsonl',
      'memories',
    ],
    symlinkUnavailableDegradePolicy: 'degrade_to_isolated',
  },
  transforms: [
    {
      entry: 'config.toml',
      kind: 'rewrite_toml',
      spec: {
        setStringValues: {
          cli_auth_credentials_store: 'file',
        },
      },
    },
  ],
} satisfies ConnectedServiceStateSharingDescriptor;
