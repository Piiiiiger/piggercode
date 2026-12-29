import { encodeBase64, decodeBase64 } from '@/encryption/base64';

/**
 * Reads the backup format of a 32-byte secret key that earlier versions showed for writing down:
 * base32 (RFC 4648) without padding, in groups of five characters joined by dashes.
 */

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32ToBytes(base32: string): Uint8Array {
    // Normalize the input:
    // 1. Convert to uppercase
    // 2. Replace common mistakes: 0->O, 1->I, 8->B
    // 3. Remove all non-base32 characters (spaces, dashes, etc)
    let normalized = base32.toUpperCase()
        .replace(/0/g, 'O')  // Zero to O
        .replace(/1/g, 'I')  // One to I  
        .replace(/8/g, 'B')  // Eight to B
        .replace(/9/g, 'G'); // Nine to G (arbitrary but consistent)
    
    // Remove any non-base32 characters
    const cleaned = normalized.replace(/[^A-Z2-7]/g, '');
    
    // Check if we have any content left
    if (cleaned.length === 0) {
        throw new Error('No valid characters found');
    }
    
    const bytes: number[] = [];
    let buffer = 0;
    let bufferLength = 0;

    for (const char of cleaned) {
        const value = BASE32_ALPHABET.indexOf(char);
        if (value === -1) {
            throw new Error('Invalid base32 character');
        }

        buffer = (buffer << 5) | value;
        bufferLength += 5;

        if (bufferLength >= 8) {
            bufferLength -= 8;
            bytes.push((buffer >> bufferLength) & 0xff);
        }
    }

    return new Uint8Array(bytes);
}

/**
 * Parses a user-friendly formatted secret key back to base64url
 * @param formattedKey - Formatted string like "XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX"
 * @returns Base64url encoded secret key
 */
function parseBackupSecretKey(formattedKey: string): string {
    try {
        // Convert from base32 back to bytes
        const bytes = base32ToBytes(formattedKey);

        // Ensure we have exactly 32 bytes
        if (bytes.length !== 32) {
            throw new Error(`Invalid key length: expected 32 bytes, got ${bytes.length}`);
        }

        // Encode to base64url
        return encodeBase64(bytes, 'base64url');
    } catch (error) {
        // Re-throw specific error messages
        if (error instanceof Error) {
            if (error.message.includes('Invalid key length') || 
                error.message.includes('No valid characters found')) {
                throw error;
            }
        }
        throw new Error('Invalid secret key format');
    }
}

/**
 * Normalizes a secret key to base64url format
 * @param key - The key in either format
 * @returns Base64url encoded secret key
 */
export function normalizeSecretKey(key: string): string {
    // Trim whitespace
    const trimmed = key.trim();

    // Prefer base64url normalization first. Base64url secrets may contain `-` and `_`,
    // so we must not treat the presence of `-` as an automatic signal for base32 backup format.
    try {
        const bytes = decodeBase64(trimmed, 'base64url');
        if (bytes.length === 32) {
            return encodeBase64(bytes, 'base64url');
        }
    } catch {
        // ignore and fall back to backup parsing below
    }

    // If base64url decoding doesn't produce a 32-byte seed, fall back to the base32 backup format.
    return parseBackupSecretKey(trimmed);
}
