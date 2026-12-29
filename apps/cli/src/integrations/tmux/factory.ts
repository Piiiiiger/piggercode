import { TmuxUtilities } from './TmuxUtilities';

const TMUX_AVAILABILITY_PROBE_TIMEOUT_MS = 60_000;

export async function isTmuxAvailable(): Promise<boolean> {
  let probeTimeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const utils = new TmuxUtilities();
    const result = await Promise.race([
      utils.executeTmuxCommand(['list-sessions']),
      new Promise<null>((resolve) => {
        probeTimeout = setTimeout(() => resolve(null), TMUX_AVAILABILITY_PROBE_TIMEOUT_MS);
      }),
    ]);
    return result !== null;
  } catch {
    return false;
  } finally {
    clearTimeout(probeTimeout);
  }
}
