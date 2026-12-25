import { open } from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';

export type CodexSessionMetaPayload = {
    id?: string;
    timestamp?: string;
    cwd?: string;
    [key: string]: unknown;
};

export function isSubagentRollout(sessionMeta: CodexSessionMetaPayload): boolean {
    const source = sessionMeta.source;
    return Boolean(
        source
        && typeof source === 'object'
        && !Array.isArray(source)
        && Object.prototype.hasOwnProperty.call(source, 'subagent'),
    );
}

async function readFirstLine(filePath: string): Promise<string | null> {
    const chunkBytes = 4 * 1024;
    try {
        const fh = await open(filePath, 'r');
        try {
            const decoder = new StringDecoder('utf8');
            const chunk = Buffer.allocUnsafe(chunkBytes);
            let readOffset = 0;
            const parts: string[] = [];

            // session_meta includes full base instructions; its first record has no vendor size cap.
            // Stop at its newline so even a large transcript only needs its metadata head.
            while (true) {
                const res = await fh.read(chunk, 0, chunk.byteLength, readOffset);
                if (res.bytesRead <= 0) break;
                readOffset += res.bytesRead;
                const text = decoder.write(chunk.subarray(0, res.bytesRead));
                const idx = text.indexOf('\n');
                if (idx !== -1) {
                    parts.push(text.slice(0, idx));
                    const line = parts.join('').trim();
                    return line.length > 0 ? line : null;
                }
                parts.push(text);
                if (res.bytesRead < chunk.byteLength) break;
            }

            parts.push(decoder.end());
            const line = parts.join('').trim();
            return line.length > 0 ? line : null;
        } finally {
            await fh.close();
        }
    } catch {
        return null;
    }
}

export async function readCodexSessionMetaFromRollout(filePath: string): Promise<CodexSessionMetaPayload | null> {
    const line = await readFirstLine(filePath);
    if (!line) return null;
    try {
        const parsed = JSON.parse(line) as any;
        if (!parsed || typeof parsed !== 'object') return null;
        if (parsed.type !== 'session_meta') return null;
        const payload = parsed.payload;
        if (!payload || typeof payload !== 'object') return null;
        return payload as CodexSessionMetaPayload;
    } catch {
        return null;
    }
}
