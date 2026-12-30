import { describe, expect, it } from 'vitest';

import { SharedFolderSearchRequestSchema, SharedFolderSearchResponseSchema } from './sharedFolderSearch.js';

describe('a search in a shared folder', () => {
  const place = { folder: 'code', path: 'app' };

  it('names what to look for, never the options of a program', () => {
    const parsed = SharedFolderSearchRequestSchema.parse({
      ...place,
      search: {
        kind: 'text', pattern: 'needle', in: 'src', globs: ['*.ts'], leaveOut: ['/secrets'], context: 2,
        args: ['--pre', 'sh'],
      },
    });

    expect(parsed.search).toEqual({
      kind: 'text', pattern: 'needle', in: 'src', globs: ['*.ts'], leaveOut: ['/secrets'], context: 2,
    });
  });

  it('is refused without the list of what the agent may not read', () => {
    const search = { kind: 'files', in: '.', globs: ['*.ts'] };

    expect(SharedFolderSearchRequestSchema.safeParse({ ...place, search }).success).toBe(false);
    expect(SharedFolderSearchRequestSchema.safeParse({ ...place, search: { ...search, leaveOut: [] } }).success).toBe(true);
  });

  it('is answered with what it found, or with the reason it was not carried out', () => {
    const answers = [
      { success: true, text: 'a.ts' },
      { success: false, error: 'Remote commands are turned off on this computer.' },
    ];

    expect(answers.map((answer) => SharedFolderSearchResponseSchema.parse(answer))).toEqual(answers);
    expect(SharedFolderSearchResponseSchema.safeParse({ success: true }).success).toBe(false);
  });
});
