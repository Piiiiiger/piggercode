import { Writable } from 'node:stream';

import Fastify from 'fastify';
import pino, { type LevelWithSilent } from 'pino';
import { describe, expect, it } from 'vitest';

import { serializeHttpRequestForLog } from '@/utils/logging/log';

import { requestLog } from './requestLog';

/** What the relay's log says after these requests, line by line. */
async function logOf(level: LevelWithSilent, urls: readonly string[]): Promise<Record<string, any>[]> {
    const lines: Record<string, any>[] = [];
    const destination = new Writable({
        write(chunk, _encoding, callback) {
            lines.push(JSON.parse(String(chunk)));
            callback();
        },
    });
    const app = Fastify({
        loggerInstance: pino({ level, serializers: { req: serializeHttpRequestForLog } }, destination),
        logController: requestLog,
    });
    app.get('/fine', async () => ({ ok: true }));
    app.get('/refused', async (_request, reply) => reply.code(409).send({ error: 'conflict' }));
    try {
        for (const url of urls) await app.inject({ method: 'GET', url });
    } finally {
        await app.close();
    }
    return lines;
}

describe('the relay’s log of requests', () => {
    it('has one line for a request that was refused, which says what it was, and none for the others', async () => {
        const lines = await logOf('info', ['/fine', '/refused?page=2', '/fine']);

        expect(lines).toEqual([expect.objectContaining({
            msg: 'request completed',
            req: expect.objectContaining({ method: 'GET', url: '/refused?page=2' }),
            res: { statusCode: 409 },
            responseTime: expect.any(Number),
        })]);
    });

    it('has them all at the level debug', async () => {
        const lines = await logOf('debug', ['/fine']);

        expect(lines.map(({ msg }) => msg)).toEqual(['incoming request', 'request completed']);
    });
});
