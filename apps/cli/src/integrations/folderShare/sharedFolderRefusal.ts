import type { FailureReason } from '@piggercode/protocol';

/** Why a request about a shared folder is not carried out, on either side: in English, and as a reason the app says itself. */
export type SharedFolderRefusal = Readonly<{ success: false; errorCode: string; error: string; failureReason?: FailureReason }>;

export function refuseSharedFolderRequest(errorCode: string, error: string, failureReason?: FailureReason): SharedFolderRefusal {
  return { success: false, errorCode, error, ...(failureReason ? { failureReason } : {}) };
}
