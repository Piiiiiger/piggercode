import { describe, expect, it } from 'vitest';

import { isNoToolsExecutionRun, permissionModeForExecutionRunPolicy } from './permissionModeForExecutionRunPolicy';

const NO_TOOLS_SPELLINGS = ['no_tools', 'no-tools', 'no tools', 'notools', ' NO__TOOLS '];

describe('permissionModeForExecutionRunPolicy', () => {
  it.each(['read_only', 'read-only', 'read only', 'READONLY', 'read', 'ro', 'plan', ...NO_TOOLS_SPELLINGS])(
    'keeps a run read-only that was admitted as "%s"',
    (raw) => {
      expect(permissionModeForExecutionRunPolicy(raw)).toBe('read-only');
    },
  );

  it('maps the policy to write in the workspace onto its mode, and passes modes through', () => {
    expect(permissionModeForExecutionRunPolicy('workspace_write')).toBe('safe-yolo');
    expect(permissionModeForExecutionRunPolicy('safe-yolo')).toBe('safe-yolo');
    expect(permissionModeForExecutionRunPolicy('yolo')).toBe('yolo');
    expect(permissionModeForExecutionRunPolicy('default')).toBe('default');
  });

  it.each(['', 'not-a-mode', 'auto', 'workspace', 'safe', 'full', 'bypass', 'danger', 'dontask', 'acceptEdits', 'bypassPermissions'])(
    'still asks before a write in a run started with "%s"',
    (raw) => {
      expect(permissionModeForExecutionRunPolicy(raw)).toBe('default');
    },
  );
});

describe('isNoToolsExecutionRun', () => {
  it.each(NO_TOOLS_SPELLINGS)('knows "%s"', (raw) => {
    expect(isNoToolsExecutionRun(raw)).toBe(true);
  });

  it.each(['', 'read_only', 'plan', 'default'])('does not take "%s" for it', (raw) => {
    expect(isNoToolsExecutionRun(raw)).toBe(false);
  });
});
