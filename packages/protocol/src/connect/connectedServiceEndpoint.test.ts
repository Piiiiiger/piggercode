import { describe, expect, it } from 'vitest';

import { ConnectedServiceEndpointV1Schema, readConnectedServiceEndpointUrl } from './connectedServiceEndpoint';

describe('readConnectedServiceEndpointUrl', () => {
  it.each([
    ['https://api.example.com/anthropic', 'https://api.example.com/anthropic'],
    ['  https://API.Example.com/anthropic/  ', 'https://api.example.com/anthropic'],
    ['https://gateway', 'https://gateway'],
    ['https://studio.local:8443', 'https://studio.local:8443'],
    ['http://localhost:4000', 'http://localhost:4000'],
    ['http://proxy.localhost:4000/v1', 'http://proxy.localhost:4000/v1'],
    ['http://127.0.0.1:4000', 'http://127.0.0.1:4000'],
    ['http://192.168.1.5:4000', 'http://192.168.1.5:4000'],
    ['http://169.254.1.5', 'http://169.254.1.5'],
    ['http://[fd00::1]:4000', 'http://[fd00::1]:4000'],
  ])('accepts %s', (raw, url) => {
    expect(readConnectedServiceEndpointUrl(raw)).toEqual({ ok: true, url });
  });

  it.each([
    // In the clear over a network others share: the key and the conversation would be readable there.
    'http://api.example.com/anthropic',
    'http://8.8.8.8',
    'http://[2606:4700:4700::1111]',
    'http://100.64.0.1',
    'http://0.0.0.0:4000',
    // A name says nothing about where it leads.
    'http://gateway',
    'http://studio.local',
  ])('asks for https at %s', (raw) => {
    expect(readConnectedServiceEndpointUrl(raw)).toEqual({ ok: false, problem: 'https_required' });
  });

  it.each([
    '', '   ', 'api.example.com', 'ftp://api.example.com', 'https://', 'not an address',
    'https://user@api.example.com', 'https://user:secret@api.example.com',
    'https://api.example.com/anthropic?key=1', 'https://api.example.com/anthropic#part',
  ])('refuses %j', (raw) => {
    expect(readConnectedServiceEndpointUrl(raw)).toEqual({ ok: false, problem: 'invalid' });
  });
});

describe('ConnectedServiceEndpointV1Schema', () => {
  const endpoint = { baseUrl: 'https://api.example.com/anthropic', model: 'big-model[1m]' };

  it('holds the address, the model names and the context length', () => {
    const full = { ...endpoint, smallModel: 'small-model', contextWindowTokens: 1_000_000 };
    expect(ConnectedServiceEndpointV1Schema.parse(full)).toEqual(full);
    expect(ConnectedServiceEndpointV1Schema.parse(endpoint)).toEqual(endpoint);
  });

  it.each([
    [{ ...endpoint, baseUrl: 'http://api.example.com' }],
    // One spelling of an address, so that two records can be compared.
    [{ ...endpoint, baseUrl: 'https://api.example.com/anthropic/' }],
    [{ ...endpoint, model: '   ' }],
    [{ ...endpoint, model: 'big\nmodel' }],
    [{ ...endpoint, smallModel: '' }],
    [{ ...endpoint, contextWindowTokens: 0 }],
    [{ ...endpoint, contextWindowTokens: 1.5 }],
    [{ ...endpoint, headers: { 'x-api-key': 'k' } }],
    [{ baseUrl: endpoint.baseUrl }],
  ])('refuses %j', (value) => {
    expect(ConnectedServiceEndpointV1Schema.safeParse(value).success).toBe(false);
  });

  it('keeps any other character of a model name', () => {
    expect(ConnectedServiceEndpointV1Schema.parse({ ...endpoint, model: ' vendor/$model:large ' }).model).toBe('vendor/$model:large');
  });
});
