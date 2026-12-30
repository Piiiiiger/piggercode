import { LogController, type FastifyReply, type FastifyRequest } from 'fastify';

/**
 * Requests in the relay's log: one line for each that ended with an error, which says what was asked. Two lines for
 * every request made up 95 % of the log, some 25 MB a day for one person; the level `debug` still has them. How many
 * there are and how long they take is in the metrics (`enableMonitoring`).
 */
class RequestLog extends LogController {
    override incomingRequest(request: FastifyRequest): void {
        request.log.debug({ req: request }, 'incoming request');
    }

    override requestCompleted(error: Error | null | undefined, request: FastifyRequest, reply: FastifyReply): void {
        const said = { req: request, res: reply, responseTime: reply.elapsedTime };
        if (error) reply.log.error({ ...said, err: error }, 'request errored');
        else reply.log[reply.statusCode >= 400 ? 'info' : 'debug'](said, 'request completed');
    }
}

export const requestLog = new RequestLog();
