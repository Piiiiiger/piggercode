import { PassThrough, Writable } from 'node:stream';

import { expect, it, vi } from 'vitest';

import { Query } from './query';

/** Claude Code’s side of the connection: what it was sent, and what it says. */
function connect(options: Readonly<{ writeFails?: boolean }> = {}) {
  const sent: { request_id: string; request: { subtype: string } }[] = [];
  const stdin = new Writable({
    write(chunk: Buffer, _encoding, done) {
      if (options.writeFails) return done(new Error('write EPIPE'));
      sent.push(...chunk.toString().trim().split('\n').map((line) => JSON.parse(line)));
      done();
    },
  });
  stdin.on('error', () => {});
  const stdout = new PassThrough();
  // The process lives on in every one of these cases.
  const query = new Query(stdin, stdout, new Promise(() => {}));
  const say = (message: unknown) => void stdout.write(`${JSON.stringify(message)}\n`);
  const answer = (index: number, response: Record<string, unknown>) =>
    say({ type: 'control_response', response: { request_id: sent[index]!.request_id, ...response } });
  return { query, sent, stdout, say, answer };
}

const outcome = (request: Promise<unknown>) => request.then((value) => value, (error: Error) => error.message);

it('gives each request its own answer, in whatever order they come', async () => {
  const { query, sent, answer } = connect();
  const [first, second] = [outcome(query.getSettings()), outcome(query.getSettings())];
  await vi.waitFor(() => expect(sent.map(({ request }) => request.subtype)).toEqual(['get_settings', 'get_settings']));

  answer(1, { subtype: 'success', response: { sources: ['second'] } });
  answer(0, { subtype: 'error', error: 'Unsupported control request subtype: get_settings' });

  expect(await second).toEqual({ sources: ['second'] });
  expect(await first).toBe('Unsupported control request subtype: get_settings');
});

it('stops waiting when its caller does, and takes no notice of the late answer', async () => {
  const { query, sent, say, answer } = connect();
  const caller = new AbortController();
  const abandoned = outcome(query.getSettings(caller.signal));
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  caller.abort();
  expect(await abandoned).toContain('cancelled');
  expect(await outcome(query.getSettings(caller.signal))).toContain('cancelled');
  expect(sent).toHaveLength(1);

  answer(0, { subtype: 'success', response: {} });
  say({ type: 'assistant', message: { role: 'assistant', content: [] } });
  expect((await query.next()).value).toMatchObject({ type: 'assistant' });
});

it('ends every open request when Claude Code can answer no more, though its process still runs', async () => {
  const { query, sent, stdout } = connect();
  const open = [outcome(query.getSettings()), outcome(query.interrupt())];
  await vi.waitFor(() => expect(sent).toHaveLength(2));
  stdout.end();

  for (const request of open) expect(await request).toContain('ended before it answered');
  expect(await outcome(query.getSettings())).toContain('ended before it answered');
  expect(sent).toHaveLength(2);
});

it('says at once when a request cannot be written', async () => {
  expect(await outcome(connect({ writeFails: true }).query.getSettings())).toBe('write EPIPE');
});
