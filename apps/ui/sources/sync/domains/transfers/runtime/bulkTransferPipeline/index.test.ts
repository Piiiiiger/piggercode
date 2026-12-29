import { describe, expect, it, vi } from 'vitest';

import { createEncryptedTransferChunkEnvelope } from './transferChunkEncryption';

import {
    downloadBulkPayloadToFile,
    uploadBulkPayloadFromFile,
} from './index';

describe('bulkTransferPipeline', () => {
    it('uploads a file-backed payload and closes the reader after finalizing', async () => {
        const close = vi.fn(async () => {});
        const readBytes = vi.fn(async (offset: number, length: number) =>
            new TextEncoder().encode('hello').subarray(offset, offset + length),
        );
        const sendChunk = vi.fn(async (_request: {
            uploadId: string;
            index: number;
            payloadBase64: string;
            encryptedDataKeyEnvelopeBase64: string;
        }) => ({ success: true as const }));
        const finalize = vi.fn(async (_request: { uploadId: string }) => ({
            success: true as const,
            remotePath: '/tmp/hello.txt',
        }));

        await expect(uploadBulkPayloadFromFile({
            fileReader: {
                sizeBytes: 5,
                readBytes,
                close,
            },
            init: async () => ({
                success: true as const,
                uploadId: 'upload-1',
                chunkSizeBytes: 2,
                recipientPublicKeyBase64: Buffer.alloc(32, 9).toString('base64'),
            }),
            sendChunk,
            finalize,
        })).resolves.toEqual({
            success: true,
            remotePath: '/tmp/hello.txt',
        });

        expect(readBytes).toHaveBeenCalledTimes(3);
        expect(sendChunk).toHaveBeenCalledTimes(3);
        expect(finalize).toHaveBeenCalledWith({ uploadId: 'upload-1' });
        expect(close).toHaveBeenCalledTimes(1);
    });

    it('downloads an encrypted payload into the provided file sink and closes it on success', async () => {
        const written: Uint8Array[] = [];
        const close = vi.fn(async () => {});
        const cleanup = vi.fn(async () => {});
        let recipientPublicKeyBase64 = '';

        await expect(downloadBulkPayloadToFile({
            destination: {
                writeBytes: async (bytes) => {
                    written.push(bytes);
                },
                close,
                cleanup,
            },
            init: async (request) => {
                recipientPublicKeyBase64 = request.recipientPublicKeyBase64;
                return {
                    success: true as const,
                    downloadId: 'download-1',
                    chunkSizeBytes: 4,
                    sizeBytes: 5,
                    name: 'hello.txt',
                };
            },
            readChunk: async (request) => {
                if (request.index === 0) {
                    return {
                        success: true as const,
                        ...await createEncryptedTransferChunkEnvelope({
                            transferId: request.downloadId,
                            sequence: request.index,
                            payload: new TextEncoder().encode('he'),
                            recipientPublicKeyBase64,
                            randomBytes: (length) => new Uint8Array(length).fill(11),
                        }),
                        isLast: false,
                    };
                }

                return {
                    success: true as const,
                    ...await createEncryptedTransferChunkEnvelope({
                        transferId: request.downloadId,
                        sequence: request.index,
                        payload: new TextEncoder().encode('llo'),
                        recipientPublicKeyBase64,
                        randomBytes: (length) => new Uint8Array(length).fill(13),
                    }),
                    isLast: true,
                };
            },
            finalize: async (_request) => ({ success: true as const }),
        })).resolves.toEqual({
            ok: true,
            name: 'hello.txt',
            sizeBytes: 5,
        });

        expect(new TextDecoder().decode(Uint8Array.from(written.flatMap((chunk) => Array.from(chunk))))).toBe('hello');
        expect(close).toHaveBeenCalledTimes(1);
        expect(cleanup).not.toHaveBeenCalled();
    });

    it.each(['init', 'close'])('cleans up a destination after a thrown %s failure while preserving the original error', async (phase) => {
        const originalError = new Error(`${phase} failed`);
        const buffered: Uint8Array[] = [];
        let destinationExists = true;
        let recipientPublicKeyBase64 = '';
        const result = downloadBulkPayloadToFile({
            destination: {
                writeBytes: async bytes => { buffered.push(bytes); },
                close: async () => { if (phase === 'close') throw originalError; },
                cleanup: async () => { buffered.length = 0; destinationExists = false; },
            },
            init: async request => {
                if (phase === 'init') throw originalError;
                recipientPublicKeyBase64 = request.recipientPublicKeyBase64;
                return { success: true, downloadId: 'failed-download', chunkSizeBytes: 3, sizeBytes: 3, name: 'video.mp4' };
            },
            readChunk: async request => ({
                success: true,
                ...await createEncryptedTransferChunkEnvelope({
                    transferId: request.downloadId, sequence: request.index, payload: new Uint8Array([1, 2, 3]),
                    recipientPublicKeyBase64, randomBytes: length => new Uint8Array(length).fill(29),
                }),
                isLast: true,
            }),
            finalize: async () => ({ success: true }),
        });
        await expect(result).rejects.toBe(originalError);
        expect(buffered).toEqual([]);
        expect(destinationExists).toBe(false);
    });

    it('reports cleanup failure alongside the original close failure', async () => {
        const originalError = new Error('Disk close failed');
        const cleanupError = new Error('File delete failed');
        let recipientPublicKeyBase64 = '';
        const result = downloadBulkPayloadToFile({
            destination: {
                writeBytes: async () => {},
                close: async () => { throw originalError; },
                cleanup: async () => { throw cleanupError; },
            },
            init: async request => {
                recipientPublicKeyBase64 = request.recipientPublicKeyBase64;
                return { success: true, downloadId: 'failed-cleanup', chunkSizeBytes: 3, sizeBytes: 3, name: 'video.mp4' };
            },
            readChunk: async request => ({
                success: true,
                ...await createEncryptedTransferChunkEnvelope({
                    transferId: request.downloadId, sequence: request.index, payload: new Uint8Array([1, 2, 3]),
                    recipientPublicKeyBase64, randomBytes: length => new Uint8Array(length).fill(31),
                }),
                isLast: true,
            }),
            finalize: async () => ({ success: true }),
        });
        await expect(result).rejects.toMatchObject({ errors: [originalError, cleanupError] });
        await expect(result).rejects.toThrow(/Disk close failed.*File delete failed/);
    });
});
