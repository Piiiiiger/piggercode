import { decodeBase64, encodeBase64 } from '@/encryption/base64';

export function makeSequentialSecretBytes(): Uint8Array {
    const bytes = new Uint8Array(32);
    for (let index = 0; index < 32; index += 1) {
        bytes[index] = index;
    }
    return bytes;
}

export function makePatternSecretBytes(multiplier: number, offset: number): Uint8Array {
    const bytes = new Uint8Array(32);
    for (let index = 0; index < 32; index += 1) {
        bytes[index] = (index * multiplier + offset) % 256;
    }
    return bytes;
}

export function toBase64Url(bytes: Uint8Array): string {
    return encodeBase64(bytes, 'base64url');
}

export const sequentialSecretBytes = makeSequentialSecretBytes();
export const sequentialSecretBase64 = toBase64Url(sequentialSecretBytes);
export const fullFFSecretBytes = new Uint8Array(32).fill(255);
export const fullFFSecretBase64 = toBase64Url(fullFFSecretBytes);
export const patternedSecretBytes = makePatternSecretBytes(7, 13);
export const patternedSecretBase64 = toBase64Url(patternedSecretBytes);

/** The backup format as earlier versions of the app showed it for writing down. */
export function writeInBackupFormat(secretKey: string): string {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    const bits = Array.from(decodeBase64(secretKey, 'base64url'), (byte) => byte.toString(2).padStart(8, '0')).join('');
    const characters = (bits.match(/.{1,5}/g) ?? []).map((group) => alphabet[parseInt(group.padEnd(5, '0'), 2)]).join('');
    return (characters.match(/.{1,5}/g) ?? []).join('-');
}
