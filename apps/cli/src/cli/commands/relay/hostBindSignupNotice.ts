/**
 * What binding the relay beyond this computer means for who can sign up on it.
 *
 * `relay host install` binds loopback by default. `--expose`, `--lan` and
 * `--host <ip>` move it onto a network other machines share, and a new relay
 * gives its one account to whoever signs up on it first.
 *
 * Information only. No policy, no default and no emitted env changes here: the
 * decision stays the operator's, and the docs page carries the alternatives.
 *
 * Decision and copy only; printing (and its colors) stay with the command.
 */

import { isLoopbackHostname } from '@piggercode/protocol';

export type RelayBindSignupNotice = Readonly<{
  /** One line, printed as the notice's heading. */
  headline: string;
  /** The rest of the note. */
  details: readonly string[];
}>;

/** Where the operator reads how to open sign-up for others, or close it altogether. */
const AUTH_DOCS_URL = 'https://github.com/Piiiiiger/piggercode/blob/pigger/docs/deployment.md#settings-of-the-relay';

export function describeRelayBindSignupExposure(
  /** The relay's `PIGGERCODE_SERVER_HOST` override, or null to keep its default. */
  bindHost: string | null,
): RelayBindSignupNotice | null {
  const host = String(bindHost ?? '').trim();

  // No override means the relay runtime's own default, which is 127.0.0.1.
  if (!host) return null;

  // `0.0.0.0` is deliberately not loopback: it is every interface, which is the
  // widest bind of the three and the one `--expose` asks for.
  if (isLoopbackHostname(host)) return null;

  return {
    headline: `This relay listens on ${host}, not only on this computer.`,
    details: [
      'The first account created on it closes sign-up, so make sure that one is yours.',
      `To let others in, set AUTH_ANONYMOUS_SIGNUP_ENABLED=true: ${AUTH_DOCS_URL}`,
    ],
  };
}
