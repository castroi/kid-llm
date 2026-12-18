// @vitest-environment node
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SAFE_FETCH } from './providers';

/**
 * What the provider code needs from its runtime, checked on Node itself rather than on a test's
 * stand-in: the other tests hand the code a fake fetch, so Node's own fetch never saw these options.
 * If any of this fails on a server's runtime, the code must not be used there: never drop an option
 * or fall back to a plain call to make it pass.
 */

let server: Server;
let base = '';
const hits: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    hits.push(req.url ?? '');
    if (req.url === '/moved') {
      res.writeHead(302, { Location: '/elsewhere' });
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(req.headers.cookie === undefined && req.headers.referer === undefined ? 'clean' : 'sent too much');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe('Node as a runtime for the provider code', () => {
  it('its own fetch takes every option the code sends, and sends no cookie or referrer', async () => {
    const response = await fetch(`${base}/ok`, { method: 'POST', body: '{}', ...SAFE_FETCH });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('clean');
  });

  it('its own fetch refuses a redirect and never follows it', async () => {
    const before = hits.length;
    await expect(fetch(`${base}/moved`, { ...SAFE_FETCH })).rejects.toThrow(TypeError);
    expect(hits.slice(before)).toEqual(['/moved']);
  });

  it('its WebCrypto checks the ECDSA signatures the enclave checks need (P-256 for Intel, P-384 for AWS)', async () => {
    for (const [namedCurve, hash] of [
      ['P-256', 'SHA-256'],
      ['P-384', 'SHA-384'],
    ] as const) {
      const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve }, false, ['sign', 'verify']);
      const data = new TextEncoder().encode('quote');
      const signature = await crypto.subtle.sign({ name: 'ECDSA', hash }, keys.privateKey, data);
      expect(await crypto.subtle.verify({ name: 'ECDSA', hash }, keys.publicKey, signature, data), namedCurve).toBe(true);
      expect(await crypto.subtle.verify({ name: 'ECDSA', hash }, keys.publicKey, signature, new TextEncoder().encode('other')), namedCurve).toBe(false);
    }
  });

  it('has the random source the nonces and request ids come from', () => {
    const a = crypto.getRandomValues(new Uint8Array(32));
    const b = crypto.getRandomValues(new Uint8Array(32));
    expect(a).not.toEqual(b);
  });
});
