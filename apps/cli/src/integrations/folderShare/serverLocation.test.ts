import { describe, expect, it } from 'vitest';

import { defaultServerLocation, parseServerLocation } from './serverLocation';

describe('where a shared folder shows on the server', () => {
  it('is the folder\'s own name beside the home\'s other folders unless named otherwise', () => {
    expect(defaultServerLocation('code')).toBe('code');
    expect(defaultServerLocation('work/app')).toBe('app');
    expect(parseServerLocation('~/code')).toEqual({ ok: true, at: 'code' });
    expect(parseServerLocation('projects/app/')).toEqual({ ok: true, at: 'projects/app' });
  });

  it('stays inside the home, out of hidden folders and off the command path', () => {
    for (const [code, refused] of Object.entries({
      share_place_required: ['', '~'],
      share_place_outside_home: ['/srv/code'],
      share_place_parts: ['../etc', 'a/../b'],
      share_place_hidden: ['.ssh', 'work/.config', '-x'],
      share_place_reserved: ['bin', 'bin/tools', 'local', 'local/laptop/code'],
      share_place_characters: ['a\tb', 'a\\b', "it's", 'say"hi'],
    })) {
      for (const raw of refused) expect(parseServerLocation(raw), raw).toMatchObject({ ok: false, failureReason: { code } });
    }
    expect(parseServerLocation('binaries').ok).toBe(true);
  });
});
