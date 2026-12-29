import { describe, expect, it } from 'vitest';

import { decodeBase64, encodeBase64 } from '@/encryption/base64';

import { normalizeSecretKey } from './secretKeyBackup';
import {
    fullFFSecretBase64,
    patternedSecretBase64,
    sequentialSecretBase64,
    toBase64Url,
    writeInBackupFormat,
} from './secretKeyBackup.testHelpers';

const SEQUENTIAL_BACKUP = 'AAAQE-AYEAU-DAOCA-JBIFQ-YDIOB-4IBCE-QTCQK-RMFYY-DENBW-HA5DY-PQ';

describe('normalizeSecretKey', () => {
    it('reads a key written down in the backup format of earlier versions', () => {
        expect(writeInBackupFormat(sequentialSecretBase64)).toBe(SEQUENTIAL_BACKUP);
        expect(normalizeSecretKey(SEQUENTIAL_BACKUP)).toBe(sequentialSecretBase64);
    });

    it.each([
        ['all bits set', fullFFSecretBase64],
        ['a mixed pattern', patternedSecretBase64],
    ])('loses nothing of a key with %s', (_name, secret) => {
        expect(normalizeSecretKey(writeInBackupFormat(secret))).toBe(secret);
    });

    it('reads small letters and any spacing', () => {
        const noisy = ` \n\t${SEQUENTIAL_BACKUP.toLowerCase().replace(/-/g, ' - ')}\t\n `;
        expect(normalizeSecretKey(noisy)).toBe(sequentialSecretBase64);
    });

    it('reads other separators and brackets around the key', () => {
        expect(normalizeSecretKey(`[${SEQUENTIAL_BACKUP.replace(/-/g, '._/')}]`)).toBe(sequentialSecretBase64);
    });

    it('takes 0, 1 and 8 for the letters they are mistaken for', () => {
        const confused = SEQUENTIAL_BACKUP.replace(/O/g, '0').replace(/I/g, '1').replace(/B/g, '8');
        expect(confused).not.toBe(SEQUENTIAL_BACKUP);
        expect(normalizeSecretKey(confused)).toBe(sequentialSecretBase64);
    });

    it('keeps a base64url key as it is', () => {
        expect(normalizeSecretKey(` ${sequentialSecretBase64} `)).toBe(sequentialSecretBase64);
        expect(normalizeSecretKey(fullFFSecretBase64)).toBe(fullFFSecretBase64);
    });

    it("does not take a base64url key with '-' for the backup format", () => {
        const withDash = Array.from({ length: 256 }, (_unused, value) => toBase64Url(new Uint8Array(32).fill(value)))
            .find((candidate) => candidate.includes('-'));
        if (withDash === undefined) throw new Error("no base64url key with '-' found");
        expect(decodeBase64(withDash, 'base64url')).toHaveLength(32);
        expect(normalizeSecretKey(withDash)).toBe(withDash);
    });

    it('refuses an empty key and one that is no key at all', () => {
        expect(() => normalizeSecretKey('   ')).toThrow('No valid characters found');
        expect(() => normalizeSecretKey('not-valid')).toThrow();
        expect(() => normalizeSecretKey('INVALID_SECRET')).toThrow();
    });

    it.each([16, 64])('refuses a key of %i bytes', (length) => {
        expect(() => normalizeSecretKey(encodeBase64(new Uint8Array(length), 'base64url'))).toThrow();
    });

    it('says when a backup key has the wrong length', () => {
        expect(() => normalizeSecretKey('AAAAA-BBBBB')).toThrow(/Invalid key length/);
    });
});
