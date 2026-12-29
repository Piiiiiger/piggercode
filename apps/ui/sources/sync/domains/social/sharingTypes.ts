//
// Session Sharing Types
//

/**
 * Access level for session sharing
 *
 * @remarks
 * Defines the permission level a user has when accessing a shared session:
 * - `view`: Read-only access to session messages and metadata
 * - `edit`: Can send messages but cannot manage sharing settings
 * - `admin`: Full access including sharing management
 */
export type ShareAccessLevel = 'view' | 'edit' | 'admin';

/**
 * User profile information included in share responses
 *
 * @remarks
 * This is a subset of the full user profile, containing only the information
 * necessary for displaying who has access to a session.
 */
export interface ShareUserProfile {
    /** Unique user identifier */
    id: string;
    /** User's unique username */
    username: string | null;
    /** User's first name, if set */
    firstName: string | null;
    /** User's last name, if set */
    lastName: string | null;
    /** URL to user's avatar image, if set */
    avatar: string | null;
}

/**
 * Session share (direct user-to-user sharing)
 *
 * @remarks
 * Represents a direct share of a session between two users. The session owner
 * can share with specific users who must be friends. Each share has an access
 * level that determines what the shared user can do.
 *
 * The `encryptedDataKey` is only present when the current user is the recipient
 * of the share, allowing them to decrypt the session data.
 */
export interface SessionShare {
    /** Unique identifier for this share */
    id: string;
    /** ID of the session being shared */
    sessionId: string;
    /** User who receives access to the session */
    sharedWithUser: ShareUserProfile;
    /** User who created the share (optional, only in some contexts) */
    sharedBy?: ShareUserProfile;
    /** Access level granted to the shared user */
    accessLevel: ShareAccessLevel;
    /**
     * Whether the recipient can approve permission prompts (delegated to the owner daemon)
     *
     * @remarks
     * This is a per-recipient opt-in. When enabled, recipients with edit/admin access
     * can approve tool/permission prompts that execute on the owner's machine.
     */
    canApprovePermissions: boolean;
    /**
     * Session data encryption key, encrypted with the recipient's public key
     *
     * @remarks
     * Base64 encoded. Only present when accessing as the shared user.
     * Used to decrypt the session's messages and data.
     */
    encryptedDataKey?: string;
    /** Timestamp when the share was created (milliseconds since epoch) */
    createdAt: number;
    /** Timestamp when the share was last updated (milliseconds since epoch) */
    updatedAt: number;
}

//
// API Request/Response Types
//

/**
 * Request to create or update a session share
 *
 * @remarks
 * Used when sharing a session with a specific user. The user must be a friend
 * of the session owner. The server will handle encryption of the data key with
 * the recipient's public key.
 */
export interface CreateSessionShareRequest {
    /** ID of the user to share with */
    userId: string;
    /** Access level to grant */
    accessLevel: ShareAccessLevel;
    /** Whether this recipient can approve permission prompts (edit/admin only) */
    canApprovePermissions?: boolean;
    /** Base64 encoded (v0 + box bundle); required for encrypted (`e2ee`) sessions only */
    encryptedDataKey?: string;
}

/** Response containing a single session share */
export interface SessionShareResponse {
    /** The created or updated share */
    share: SessionShare;
}

/** Response containing multiple session shares */
export interface SessionSharesResponse {
    /** List of shares for a session */
    shares: SessionShare[];
}

//
// Error Types
//

/**
 * Base error class for session sharing operations
 *
 * @remarks
 * All session sharing errors extend from this class for easy error handling.
 */
export class SessionSharingError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'SessionSharingError';
    }
}

/**
 * Error thrown when a requested share does not exist
 *
 * @remarks
 * This can occur when trying to access, update, or delete a share that
 * has already been deleted or never existed.
 */
export class ShareNotFoundError extends SessionSharingError {
    constructor() {
        super('Share not found');
        this.name = 'ShareNotFoundError';
    }
}
