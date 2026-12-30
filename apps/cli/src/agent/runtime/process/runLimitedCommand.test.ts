import { tmpdir } from 'node:os';

import { describe, expect, it } from 'vitest';

import { runLimitedCommand } from './runLimitedCommand';

const run = (script: string, maxOutputBytes = 1_000) => runLimitedCommand({
    file: process.execPath,
    args: ['--eval', script],
    cwd: tmpdir(),
    maxOutputBytes,
});

describe('runLimitedCommand', () => {
    it('reads a character that arrives in two parts as one, on both outputs', async () => {
        const result = await run(`
            const bytes = Buffer.from('密钥é.pem');
            for (const out of [process.stdout, process.stderr]) out.write(bytes.subarray(0, 2));
            setTimeout(() => { for (const out of [process.stdout, process.stderr]) out.write(bytes.subarray(2)); }, 100);
        `);

        expect(result).toEqual({ end: 'finished', stdout: '密钥é.pem', stderr: '密钥é.pem', exitCode: 0 });
    });

    it('keeps no more than the bytes it may take', async () => {
        const result = await run(`process.stdout.write('ab密钥'); setInterval(() => {}, 1_000);`, 5);

        expect(result).toMatchObject({ end: 'outputLimit', stdout: 'ab密', exitCode: -1 });
    });
});
