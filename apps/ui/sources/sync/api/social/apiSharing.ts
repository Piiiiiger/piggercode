import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { backoff } from '@/utils/timing/time';
import { createSessionSocialRequest } from '@/sync/api/social/createSessionSocialRequest';
import {
    SessionShare,
    SessionShareResponse,
    SessionSharesResponse,
    CreateSessionShareRequest,
    ShareNotFoundError,
    SessionSharingError
} from '@/sync/domains/social/sharingTypes';

/**
 * Get all shares for a session
 *
 * @param credentials - User authentication credentials
 * @param sessionId - ID of the session to get shares for
 * @returns List of all shares for the session
 * @throws {SessionSharingError} If the user doesn't have permission (not owner/admin)
 * @throws {Error} For other API errors
 *
 * @remarks
 * Only the session owner or users with admin access can view all shares.
 * The returned shares include information about who has access and their
 * access levels.
 */
export async function getSessionShares(
    credentials: AuthCredentials,
    sessionId: string
): Promise<SessionShare[]> {
    return await backoff(async () => {
        const request = createSessionSocialRequest(credentials, sessionId);
        const response = await request(`/v1/sessions/${sessionId}/shares`, { method: 'GET' });

        if (!response.ok) {
            if (response.status === 403) {
                throw new SessionSharingError('Forbidden');
            }
            throw new Error(`Failed to get session shares: ${response.status}`);
        }

        const data: SessionSharesResponse = await response.json();
        return data.shares;
    });
}

/**
 * Share a session with a specific user
 *
 * @param credentials - User authentication credentials
 * @param sessionId - ID of the session to share
 * @param request - Share creation request containing userId and accessLevel
 * @returns The created or updated share
 * @throws {SessionSharingError} If sharing fails (not friends, forbidden, etc.)
 * @throws {Error} For other API errors
 *
 * @remarks
 * Only the session owner or users with admin access can create shares.
 * The target user must be a friend of the owner. If a share already exists
 * for the user, it will be updated with the new access level.
 *
 * The client must provide `encryptedDataKey` (the session DEK wrapped for the
 * recipient's content public key). The server stores it as an opaque blob.
 */
export async function createSessionShare(
    credentials: AuthCredentials,
    sessionId: string,
    request: CreateSessionShareRequest
): Promise<SessionShare> {
    return await backoff(async () => {
        const scopedRequest = createSessionSocialRequest(credentials, sessionId);
        const response = await scopedRequest(`/v1/sessions/${sessionId}/shares`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(request)
        });

        if (!response.ok) {
            if (response.status === 403) {
                const error = await response.json();
                throw new SessionSharingError(error.error || 'Forbidden');
            }
            if (response.status === 400) {
                const error = await response.json();
                throw new SessionSharingError(error.error || 'Bad request');
            }
            throw new Error(`Failed to create session share: ${response.status}`);
        }

        const data: SessionShareResponse = await response.json();
        return data.share;
    });
}

/**
 * Update the access level of an existing share
 *
 * @param credentials - User authentication credentials
 * @param sessionId - ID of the session
 * @param shareId - ID of the share to update
 * @param accessLevel - New access level to grant
 * @returns The updated share
 * @throws {SessionSharingError} If the user doesn't have permission
 * @throws {ShareNotFoundError} If the share doesn't exist
 * @throws {Error} For other API errors
 *
 * @remarks
 * Only the session owner or users with admin access can update shares.
 */
export async function updateSessionShare(
    credentials: AuthCredentials,
    sessionId: string,
    shareId: string,
    patch: { accessLevel?: 'view' | 'edit' | 'admin'; canApprovePermissions?: boolean }
): Promise<SessionShare> {
    return await backoff(async () => {
        const request = createSessionSocialRequest(credentials, sessionId);
        const response = await request(`/v1/sessions/${sessionId}/shares/${shareId}`, {
            method: 'PATCH',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(patch)
        });

        if (!response.ok) {
            if (response.status === 403) {
                throw new SessionSharingError('Forbidden');
            }
            if (response.status === 404) {
                throw new ShareNotFoundError();
            }
            throw new Error(`Failed to update session share: ${response.status}`);
        }

        const data: SessionShareResponse = await response.json();
        return data.share;
    });
}

/**
 * Delete a share and revoke user access
 *
 * @param credentials - User authentication credentials
 * @param sessionId - ID of the session
 * @param shareId - ID of the share to delete
 * @throws {SessionSharingError} If the user doesn't have permission
 * @throws {ShareNotFoundError} If the share doesn't exist
 * @throws {Error} For other API errors
 *
 * @remarks
 * Only the session owner or users with admin access can delete shares.
 * The shared user will immediately lose access to the session.
 */
export async function deleteSessionShare(
    credentials: AuthCredentials,
    sessionId: string,
    shareId: string
): Promise<void> {
    return await backoff(async () => {
        const request = createSessionSocialRequest(credentials, sessionId);
        const response = await request(`/v1/sessions/${sessionId}/shares/${shareId}`, { method: 'DELETE' });

        if (!response.ok) {
            if (response.status === 403) {
                throw new SessionSharingError('Forbidden');
            }
            if (response.status === 404) {
                throw new ShareNotFoundError();
            }
            throw new Error(`Failed to delete session share: ${response.status}`);
        }
    });
}
