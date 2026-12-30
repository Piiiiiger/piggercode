import { z } from 'zod';

import { classifyIpLiteral } from '../serverUrls/ipLiteralScope.js';

/** What keeps an address from being used: it is none, or the key would travel in the clear. */
export type ConnectedServiceEndpointUrlProblem = 'invalid' | 'https_required';

/**
 * Whether a key may go to this host without encryption. Only where the address itself says that it stays on the
 * user's own machine or network: a name without a dot or under `.local` may lead anywhere.
 */
function allowsPlainHttp(hostname: string): boolean {
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) return true;
  const scope = classifyIpLiteral(hostname);
  return scope === 'loopback' || scope === 'private' || scope === 'link_local';
}

/** The one spelling of a service's address, or why it cannot be used. */
export function readConnectedServiceEndpointUrl(raw: string):
  | Readonly<{ ok: true; url: string }>
  | Readonly<{ ok: false; problem: ConnectedServiceEndpointUrlProblem }> {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, problem: 'invalid' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, problem: 'invalid' };
  if (!url.hostname || url.username || url.password || url.search || url.hash) return { ok: false, problem: 'invalid' };
  if (url.protocol === 'http:' && !allowsPlainHttp(url.hostname)) return { ok: false, problem: 'https_required' };
  return { ok: true, url: `${url.origin}${url.pathname.replace(/\/+$/u, '')}` };
}

const EndpointUrlSchema = z.string().refine((value) => {
  const read = readConnectedServiceEndpointUrl(value);
  return read.ok && read.url === value;
}, 'Not a usable service address');

/** Any name the service takes; only what an environment variable cannot carry is refused. */
const EndpointModelSchema = z.string().trim().min(1).regex(/^\P{Cc}+$/u, 'Invalid model name');

/** A service with an address of its own that speaks the protocol of the agent's provider, and its names for models. */
export const ConnectedServiceEndpointV1Schema = z.object({
  baseUrl: EndpointUrlSchema,
  model: EndpointModelSchema,
  /** For side work such as titles; the service's `model` does it when none is named. */
  smallModel: EndpointModelSchema.optional(),
  contextWindowTokens: z.number().int().positive().optional(),
}).strict();
export type ConnectedServiceEndpointV1 = z.infer<typeof ConnectedServiceEndpointV1Schema>;
