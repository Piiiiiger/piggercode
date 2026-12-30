import { z } from 'zod';

/**
 * Why something a person asked for did not happen, as a code the app says in its own language.
 *
 * Only a reason the person can act on has one. The answer that carries it (`failureReason`) keeps its English
 * sentence as well (`error`, `errorMessage`, `message`): older apps, logs and the command line read that, and so
 * does the app for a code it does not know.
 */

/** Every code, with the names its sentence uses. */
export const FAILURE_REASON_PARAMS = {
  // Files and folders.
  path_exists: [],
  path_missing: [],
  path_is_folder: [],
  path_not_folder: [],
  path_outside_allowed: [],
  path_invalid: [],
  /** The folder the session or the browser works in: never renamed or deleted from there. */
  path_is_working_folder: [],
  /** A folder another computer shares here, and one that holds such a folder. */
  path_is_shared: ['path', 'computer'],
  path_holds_shared: ['path', 'shared', 'computer'],
  file_too_large: [],
  /** A folder to be downloaded as one archive: too much in it. */
  archive_too_large: [],
  access_denied: [],
  disk_full: [],
  disk_read_only: [],
  disk_error: [],
  path_busy: [],
  folder_not_empty: [],
  name_too_long: [],

  // A folder another computer shares here, while that computer is away.
  shared_folder_unavailable: ['path', 'computer'],

  // Sharing a folder with another computer: this computer cannot, …
  sharing_system_unsupported: [],
  sharing_needs_openssh: [],
  sharing_needs_sandbox_exec: [],
  sharing_needs_bubblewrap: [],
  // … the folder or the place cannot be used, …
  share_outside_home: [],
  share_name_unsupported: [],
  share_same_computer: [],
  share_overlaps: ['folder', 'other'],
  share_place_taken: ['place', 'folder'],
  share_place_required: [],
  share_place_outside_home: [],
  share_place_characters: [],
  share_place_parts: [],
  share_place_hidden: [],
  share_place_reserved: ['place'],
  share_place_not_empty: ['place'],
  share_place_other_computer: ['place'],
  share_place_not_folder: ['place'],
  // … or the other machine does not take it.
  share_machine_unavailable: [],
  share_machine_outdated: [],
  share_machine_address_unusable: [],
  share_needs_sshfs: [],
  share_needs_ssh_address: [],
  share_needs_host_keys: [],
  share_connection_lost: [],
  share_connection_closed: [],

  // Source control in a folder another computer shares here.
  scm_shared_read_only: [],
  scm_shared_change_blocked: [],
  scm_shared_restricted: [],
  shared_computer_unavailable: ['computer'],
  shared_computer_timeout: ['computer'],
  shared_computer_unknown: ['computer'],
  shared_computer_outdated: ['computer'],
  shared_computer_commands_off: [],
  shared_repository_outside: [],

  // Starting a session with an account.
  /** The third-party account the session is set to run on cannot be used; no other account takes its place. */
  third_party_account_unavailable: [],
  /** Its key goes only to a Claude Code that keeps it from what a project's settings name: `version` or later. */
  third_party_claude_outdated: ['version'],
  /** `PIGGERCODE_CLAUDE_PATH` leads to no program, or to another one from each folder. */
  third_party_claude_path_invalid: [],
  subscription_settings_loading: [],
  subscription_machine_not_set: [],
  subscription_other_machine: [],
  subscription_pools_paused: [],
  subscription_needs_daemon: [],
  subscription_machines_outdated: ['machines'],
  subscription_relay_outdated: [],
  subscription_pool_unsupported: [],
  subscription_refresh_off: [],
  subscription_account_unavailable: [],
  /** How much the accounts have left could not be read in time. */
  subscription_quota_unknown: [],

  // Opening a session again: its last run is not over, or nobody can tell.
  session_still_closing: [],
  session_state_unknown: [],
  /** The conversation runs in another session. */
  session_open_elsewhere: [],
  // The tmux window a session runs in: none could open (`detail` in the words of the system), or nobody can tell.
  tmux_missing: [],
  tmux_window_failed: ['detail'],
  tmux_window_unconfirmed: [],
} as const satisfies Readonly<Record<string, readonly string[]>>;

type FailureReasonParamNames = typeof FAILURE_REASON_PARAMS;
export type FailureReasonCode = keyof FailureReasonParamNames;
export type FailureReasonParams<C extends FailureReasonCode> = Readonly<Record<FailureReasonParamNames[C][number], string>>;

/** A reason this version knows, with every name its sentence uses. */
export type FailureReason = {
  [C in FailureReasonCode]: FailureReasonParamNames[C] extends readonly []
    ? Readonly<{ code: C; params?: undefined }>
    : Readonly<{ code: C; params: FailureReasonParams<C> }>;
}[FailureReasonCode];

/** As an answer carries it: also a code only a newer version knows, so that whoever passes the answer on keeps it. */
export const FailureReasonWireSchema = z.object({
  code: z.string().min(1),
  params: z.record(z.string(), z.string()).optional(),
});
export type FailureReasonWire = z.infer<typeof FailureReasonWireSchema>;

/** The `failureReason` field of an answer. An unreadable one is left out; the answer stands. */
export const FailureReasonFieldSchema = FailureReasonWireSchema.optional().catch(undefined);

function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function isFailureReasonCode(value: unknown): value is FailureReasonCode {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(FAILURE_REASON_PARAMS, value);
}

/**
 * The reason an answer gives, or null when there is none this version can say. It stands in `failureReason`; the
 * answer to a session start keeps it in its `errorDetail`.
 */
export function readFailureReason(answer: unknown): FailureReason | null {
  const carrier = asRecord(answer);
  const reason = asRecord(carrier?.failureReason) ?? asRecord(asRecord(carrier?.errorDetail)?.failureReason);
  if (!reason || !isFailureReasonCode(reason.code)) return null;
  const names: readonly string[] = FAILURE_REASON_PARAMS[reason.code];
  if (names.length === 0) return { code: reason.code } as FailureReason;
  const given = asRecord(reason.params);
  const params: Record<string, string> = {};
  for (const name of names) {
    const value = given?.[name];
    if (typeof value !== 'string' || value === '') return null;
    params[name] = value;
  }
  return { code: reason.code, params } as FailureReason;
}
