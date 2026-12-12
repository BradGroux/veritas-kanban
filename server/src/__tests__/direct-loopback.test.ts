import type { IncomingMessage, IncomingHttpHeaders } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isDirectLocalOwnerRequest } from '../utils/direct-loopback.js';

function request(peer: string | undefined, headers: IncomingHttpHeaders): IncomingMessage {
  return { socket: { remoteAddress: peer }, headers } as IncomingMessage;
}

describe('direct local owner transport', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ['TRUST_PROXY', '1'],
    ['TRUST_PROXY', 'loopback'],
    ['VERITAS_REMOTE_MODE', 'true'],
  ])(
    'requires an explicit credential on %s deployments even for an unmarked loopback connection',
    (name, value) => {
      vi.stubEnv(name, value);
      expect(isDirectLocalOwnerRequest(request('127.0.0.1', { host: 'localhost' }))).toBe(false);
    }
  );
  it('respects an explicitly configured Express proxy on embedded instances', () => {
    const input = Object.assign(request('::1', { host: 'localhost' }), { app: { get: () => 1 } });
    expect(isDirectLocalOwnerRequest(input)).toBe(false);
  });

  it.each([
    ['127.0.0.1', 'localhost:3001'],
    ['::1', '[::1]:3001'],
    ['::ffff:127.0.0.1', '127.0.0.1:3001'],
  ])('accepts a direct socket at %s with a local browser authority', (peer, host) => {
    expect(
      isDirectLocalOwnerRequest(
        request(peer, { host, origin: 'http://' + host, referer: 'http://' + host + '/board' })
      )
    ).toBe(true);
  });

  it('requires an observed local peer and a local authority', () => {
    expect(isDirectLocalOwnerRequest(request(undefined, { host: 'localhost' }))).toBe(false);
    expect(isDirectLocalOwnerRequest(request('192.0.2.1', { host: 'board.example' }))).toBe(false);
    expect(isDirectLocalOwnerRequest(request('::1', {}))).toBe(false);
    expect(isDirectLocalOwnerRequest(request('::1', { host: 'board.example' }))).toBe(false);
    expect(
      isDirectLocalOwnerRequest(
        request('::1', { host: 'localhost', origin: 'https://board.example' })
      )
    ).toBe(false);
    expect(
      isDirectLocalOwnerRequest(
        request('::1', { host: 'localhost', referer: 'https://board.example/board' })
      )
    ).toBe(false);
  });

  it.each([
    ['forwarded', 'for=192.0.2.1;proto=https'],
    ['x-forwarded-for', '192.0.2.1'],
    ['x-forwarded-host', 'board.example'],
    ['x-forwarded-proto', 'https'],
    ['x-real-ip', '192.0.2.1'],
    ['via', '1.1 example-proxy'],
  ])('classifies a connection through a proxy reporting %s as remote', (name, value) => {
    expect(
      isDirectLocalOwnerRequest(request('127.0.0.1', { host: 'localhost', [name]: value }))
    ).toBe(false);
  });
});
