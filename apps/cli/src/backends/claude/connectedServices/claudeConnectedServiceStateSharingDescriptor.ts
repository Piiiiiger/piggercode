import type { ConnectedServiceStateSharingDescriptor } from '@/backends/types';

export const claudeConnectedServiceStateSharingDescriptor = {
  providerId: 'claude',
  config: {
    entries: [
      { path: 'CLAUDE.md', mode: 'linked_or_copied' },
      { path: 'settings.json', mode: 'force_copied' },
      { path: 'settings.local.json', mode: 'force_copied' },
      { path: 'agents', mode: 'linked_or_copied' },
      { path: 'commands', mode: 'linked_or_copied' },
      { path: 'hooks', mode: 'linked_or_copied' },
      { path: 'plugins', mode: 'linked_or_copied' },
      { path: 'rules', mode: 'linked_or_copied' },
      { path: 'skills', mode: 'linked_or_copied' },
    ],
  },
  state: {
    supported: true,
    entries: ['projects'],
    symlinkUnavailableDegradePolicy: 'block_continuity',
  },
} satisfies ConnectedServiceStateSharingDescriptor;
