import { once } from 'node:events';
import { createServer } from 'node:http';

export type FakeTokenServerRequest = Readonly<{
  path: string;
  method: string;
  body: string;
}>;

/** Stands in for the address where a provider renews its logins. */
export async function startFakeTokenServer(params: Readonly<{
  respond: (request: FakeTokenServerRequest) => Readonly<{ status: number; body: unknown }>;
}>): Promise<Readonly<{
  tokenUrl: string;
  requests: () => readonly FakeTokenServerRequest[];
  stop: () => Promise<void>;
}>> {
  const requests: FakeTokenServerRequest[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      const request = { path: new URL(req.url ?? '/', 'http://127.0.0.1').pathname, method: req.method ?? 'GET', body };
      requests.push(request);
      const response = params.respond(request);
      res.statusCode = response.status;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(response.body));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address !== 'object') throw new Error('fake token server missing address');

  return {
    tokenUrl: `http://127.0.0.1:${address.port}/oauth/token`,
    requests: () => [...requests],
    stop: async () => {
      server.close();
      await once(server, 'close');
    },
  };
}
