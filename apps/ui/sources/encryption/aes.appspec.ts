import { describe, it, expect } from '@/dev/testRunner';
import { decryptAESGCMString, encryptAESGCMString } from './aes';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { encodeBase64 } from '@/encryption/base64';

describe('AES Tests', () => {
    it('should encrypt and decrypt a string', async () => {
        const key = encodeBase64(getRandomBytes(32));
        const encrypted = await encryptAESGCMString(JSON.stringify('Hello, World!'), key);
        expect(typeof encrypted).toEqual('string');
        console.log(`Encrypted: ${encrypted}`);
        const decrypted = await decryptAESGCMString(encrypted, key);
        expect(typeof decrypted).toEqual('string');
        console.log(`Decrypted: ${decrypted}`);
        expect(decrypted).toEqual(JSON.stringify('Hello, World!'));
    });
});