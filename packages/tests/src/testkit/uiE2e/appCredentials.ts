import type { Page } from '@playwright/test';

/** What the app keeps about its sign-in at a relay (`auth_credentials__srv_*` in the browser's storage). */
export type AppCredentials = Readonly<{
  token: string;
  /** The account's key as the app stores it (base64url); absent for an account without one. */
  secret: string | null;
}>;

/** The credentials of the relay the app signed in to, or `null` while it is signed out. */
async function readAppCredentials(page: Pick<Page, 'evaluate'>): Promise<AppCredentials | null> {
  return await page.evaluate(() => {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (!key?.startsWith('auth_credentials__srv_')) continue;
      const stored = JSON.parse(localStorage.getItem(key) ?? 'null') as { token?: unknown; secret?: unknown } | null;
      if (typeof stored?.token !== 'string' || !stored.token) continue;
      return { token: stored.token, secret: typeof stored.secret === 'string' && stored.secret ? stored.secret : null };
    }
    return null;
  });
}

/** The credentials of an app that must be signed in. */
export async function requireAppCredentials(page: Pick<Page, 'evaluate'>): Promise<AppCredentials> {
  const credentials = await readAppCredentials(page);
  if (!credentials) throw new Error('the app has stored no credentials');
  return credentials;
}
