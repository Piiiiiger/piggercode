const LOOPBACK = '127.0.0.1';

/**
 * The proxy exceptions of `env` with this computer among them, for a program that is to reach a server of PiggerCode's
 * on it. Programs differ in which of the two names they read first, so each gets a value.
 */
export function loopbackPastProxy(env: NodeJS.ProcessEnv): Readonly<{ NO_PROXY: string; no_proxy: string }> {
  const withLoopback = (value: string | undefined): string => {
    const exceptions = value?.trim() ?? '';
    // Only on its own does "*" mean that the proxy is for nothing.
    return exceptions === '*' ? exceptions : [exceptions, LOOPBACK].filter(Boolean).join(',');
  };
  return {
    NO_PROXY: withLoopback(env.NO_PROXY ?? env.no_proxy),
    no_proxy: withLoopback(env.no_proxy ?? env.NO_PROXY),
  };
}
