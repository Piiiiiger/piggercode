import * as crypto from 'rn-encryption';

export async function encryptAESGCMString(data: string, key64: string): Promise<string> {
    return await crypto.encryptAsyncAES(data, key64);
}

export async function decryptAESGCMString(data: string, key64: string): Promise<string | null> {
    const res = (await crypto.decryptAsyncAES(data, key64)).trim();
    return res;
}
