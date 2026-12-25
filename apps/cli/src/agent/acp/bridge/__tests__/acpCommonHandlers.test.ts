import { describe, expect, it } from 'vitest';
import { normalizePermissionRequestOptionsForAcp } from '../acpCommonHandlers';

describe('normalizePermissionRequestOptionsForAcp', () => {
  it('copies the file of the tool call into an empty input', () => {
    expect(normalizePermissionRequestOptionsForAcp({
      toolName: 'write',
      input: {},
      toolCall: {
        kind: 'edit',
        title: 'Writing to .tmp/happy-tool-ux.txt',
        locations: [{ path: '/tmp/happy-tool-ux.txt' }],
        content: [{ type: 'diff', path: 'happy-tool-ux.txt', oldText: 'a', newText: 'b' }],
        status: 'pending',
        toolCallId: 'write_file-1',
      },
    })).toMatchObject({ toolName: 'write', input: { filepath: '/tmp/happy-tool-ux.txt' } });
  });

  it('copies the file of the tool call into an empty nested input', () => {
    expect(normalizePermissionRequestOptionsForAcp({
      toolName: 'edit',
      options: {
        input: {},
        toolCall: {
          kind: 'edit',
          title: '.tmp/happy-tool-ux.txt: b => beta',
          rawInput: { path: '/tmp/happy-tool-ux.txt', oldText: 'b', newText: 'beta' },
        },
      },
    })).toMatchObject({ toolName: 'edit', options: { input: { filepath: '/tmp/happy-tool-ux.txt' } } });
  });

  it('keeps the input when the tool call names no file', () => {
    expect(normalizePermissionRequestOptionsForAcp({
      toolName: 'read',
      input: { locations: [{ path: '/tmp/x' }] },
      toolCall: { kind: 'read', title: 'ignored' },
    })).toMatchObject({ input: { locations: [{ path: '/tmp/x' }] } });
  });

  it('backfills input.filepath from toolCall.rawInput without retaining circular references', () => {
    const rawInput: any = { filepath: '/tmp/cycle.txt', diff: 'x' };
    rawInput.self = rawInput;
    const out = normalizePermissionRequestOptionsForAcp({
      input: {},
      toolCall: {
        kind: 'edit',
        rawInput,
      },
    });

    expect(out).toMatchObject({
      input: {
        filepath: '/tmp/cycle.txt',
      },
    });
    expect((out as any).input.self).toBeUndefined();
  });
});
