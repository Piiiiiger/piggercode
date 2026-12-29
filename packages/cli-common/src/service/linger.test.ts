import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { keepUserServicesAfterLogout } from './linger.js';

const me = userInfo().username;

/** A computer's `loginctl`: it remembers what it was asked, and whether the user may turn lingering on. */
describe.skipIf(process.platform === 'win32')('keepUserServicesAfterLogout', () => {
  let bin = '';
  const asked = () => (existsSync(join(bin, 'asked')) ? readFileSync(join(bin, 'asked'), 'utf8').trim().split('\n') : []);
  const computer = (state: Readonly<{ lingering: boolean; mayEnable: boolean }>) => {
    const path = join(bin, 'loginctl');
    writeFileSync(path, [
      '#!/bin/sh',
      `echo "$@" >>"${bin}/asked"`,
      `case "$*" in *show-user*) echo ${state.lingering ? 'yes' : 'no'} ;; *) exit ${state.mayEnable ? 0 : 1} ;; esac`,
      '',
    ].join('\n'));
    chmodSync(path, 0o755);
  };

  beforeEach(() => {
    bin = mkdtempSync(join(tmpdir(), 'linger-'));
    vi.stubEnv('PATH', `${bin}:/usr/bin:/bin`);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(bin, { recursive: true, force: true });
  });

  it('lets the services of this user outlive the login they were installed from', () => {
    computer({ lingering: false, mayEnable: true });

    expect(keepUserServicesAfterLogout('systemd-user')).toEqual({ ok: true, message: expect.stringContaining(me) });
    // Never a password prompt: the caller may be a script or an SSH installer.
    expect(asked().at(-1)).toBe(`--no-ask-password enable-linger ${me}`);
  });

  it('names the administrator\'s command when this user may not decide that', () => {
    computer({ lingering: false, mayEnable: false });

    expect(keepUserServicesAfterLogout('systemd-user')).toEqual({
      ok: false,
      message: expect.stringContaining(`sudo loginctl enable-linger ${me}`),
    });
  });

  it('changes and says nothing where the services already stay', () => {
    computer({ lingering: true, mayEnable: false });

    expect(keepUserServicesAfterLogout('systemd-user')).toBeNull();
    expect(asked().some((command) => command.includes('enable-linger'))).toBe(false);
  });

  it.each(['systemd-system', 'launchd-user', 'schtasks-user'] as const)('has nothing to do for %s', (backend) => {
    computer({ lingering: false, mayEnable: true });

    expect(keepUserServicesAfterLogout(backend)).toBeNull();
    expect(asked()).toEqual([]);
  });
});
