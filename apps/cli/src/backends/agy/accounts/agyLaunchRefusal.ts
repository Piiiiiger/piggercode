/** Why a session cannot start on any login, once the real home joined them (nothing to fall back to). */
export function describeAgyLaunchRefusal(refusal: string | null): string {
  if (refusal === 'daemon_unreachable') {
    return 'The PiggerCode daemon did not answer, so no Gemini account could be chosen for this session.';
  }
  if (refusal === 'namespace_unavailable') {
    return 'Gemini accounts cannot run on this machine any more: it no longer allows the user namespace they run in. The deployment guide says how to allow it.';
  }
  return `No Gemini account can run this session (${refusal ?? 'no_usable_login'}). Add or sign in an account under Accounts & usage.`;
}
