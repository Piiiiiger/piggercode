import type { ConnectedServiceQuotaMeterV1 } from './connectedServiceSchemas.js';

type NamedMeter = Pick<ConnectedServiceQuotaMeterV1, 'meterId' | 'label' | 'windowDurationMs'>;

export type ConnectedServiceQuotaWindow = 'session' | 'daily' | 'weekly';

/** Names a usage window in the reader's language. */
export type ConnectedServiceQuotaWindowNamer = (
  window: Readonly<{ kind: 'session'; hours: number } | { kind: 'daily' | 'weekly' }>,
) => string;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export function readConnectedServiceQuotaMeterNameTokens(meter: Pick<NamedMeter, 'meterId' | 'label'>): ReadonlySet<string> {
  return new Set(`${meter.meterId} ${meter.label}`.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
}

/**
 * The usage window a meter measures: from its reported duration when present (Codex), otherwise
 * from its name (Claude `five_hour` / `seven_day_*`). Weekly names are checked before daily ones
 * because `seven_day` also carries a `day` token.
 */
export function resolveConnectedServiceQuotaMeterWindow(meter: NamedMeter): ConnectedServiceQuotaWindow | null {
  const durationMs = meter.windowDurationMs;
  if (typeof durationMs === 'number' && durationMs > 0) {
    if (durationMs < DAY_MS) return 'session';
    if (durationMs < 2 * DAY_MS) return 'daily';
    if (durationMs < 8 * DAY_MS) return 'weekly';
    return null;
  }
  const tokens = readConnectedServiceQuotaMeterNameTokens(meter);
  if (tokens.has('weekly') || tokens.has('week') || tokens.has('seven')) return 'weekly';
  if (tokens.has('daily') || tokens.has('day')) return 'daily';
  if (tokens.has('session') || tokens.has('hour') || tokens.has('5h')) return 'session';
  return null;
}

/** A session window that names no length is the providers' five hours (Claude `five_hour`, Codex's primary window). */
const DEFAULT_SESSION_WINDOW_HOURS = 5;

/** A meter's name with the provider's English window word in the reader's language; a qualifier such as "(Opus)" stays. */
export function localizeConnectedServiceQuotaMeterLabel(meter: NamedMeter, nameWindow: ConnectedServiceQuotaWindowNamer): string {
  const window = resolveConnectedServiceQuotaMeterWindow(meter);
  if (!window) return meter.label;
  const durationMs = meter.windowDurationMs;
  const namedHours = Number(/^(\d+)-hour\b/u.exec(meter.label)?.[1] ?? Number.NaN);
  const hours = typeof durationMs === 'number' && durationMs >= HOUR_MS
    ? Math.round(durationMs / HOUR_MS)
    : Number.isFinite(namedHours) && namedHours > 0 ? namedHours : DEFAULT_SESSION_WINDOW_HOURS;
  const name = window === 'session' ? nameWindow({ kind: 'session', hours }) : nameWindow({ kind: window });
  return meter.label.replace(/^(?:Session|\d+-hour|Daily|Weekly)\b/u, name);
}
