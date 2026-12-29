import { userInfo } from 'node:os';

import { spawnBackgroundSync } from '../process/index.js';
import type { ServiceBackend } from './manager.js';

/** Whether a user's services outlive their login, and the sentence that says so. */
export type ServicesAfterLogout = Readonly<{ ok: boolean; message: string }>;

/**
 * systemd ends a user's services with that user's last session, so a relay or daemon installed over SSH would be
 * gone with the connection. "Lingering" keeps them. Null when there is nothing to say: another service manager,
 * or lingering is on already.
 */
export function keepUserServicesAfterLogout(backend: ServiceBackend): ServicesAfterLogout | null {
  if (backend !== 'systemd-user') return null;
  const user = userInfo().username;
  // The name is needed: without it loginctl means "the session I am called from", which may belong to nobody.
  const loginctl = (...args: readonly string[]) => spawnBackgroundSync('loginctl', ['--no-ask-password', ...args], { encoding: 'utf8' });

  if (String(loginctl('show-user', user, '--property=Linger', '--value').stdout ?? '').trim() === 'yes') return null;
  if (loginctl('enable-linger', user).status === 0) {
    return { ok: true, message: `Background services of ${user} keep running after logout.` };
  }
  return {
    ok: false,
    message: `Background services of ${user} stop at logout. An administrator can change that: sudo loginctl enable-linger ${user}`,
  };
}
