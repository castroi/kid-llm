// @vitest-environment node
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { fakePpq } from '../../packages/llm-providers/test/ppqEnclave';
import { AI_PROVIDERS } from '../../packages/llm-providers/src/catalog';
import { AiError, SAFE_FETCH, type AttestedEncryption, type FetchLike } from '../../packages/llm-providers/src/providers';
import { sendChat } from './send';

// The fake enclave's documents are signed by a test root, as in payperq.test.ts.
vi.mock('../../packages/llm-providers/src/awsRoot', async (original) => ({ ...(await original<typeof import('../../packages/llm-providers/src/awsRoot')>()), AWS_NITRO_ROOT_DER_BASE64: (await import('../../packages/llm-providers/test/nitro')).TEST_ROOT_BASE64 }));

/**
 * What the provider code needs from its runtime, checked on Node itself rather than on a test's
 * stand-in: the other tests hand the code a fake fetch, so Node's own fetch never saw these options
 * or carried an answer over a socket. If any of this fails on a server's runtime, the code must not
 * be used there: never drop an option or fall back to a plain call to make it pass. These prove
 * Node (22, as in CI) only; another runtime (Cloudflare Workers, say) needs its own run.
 */

const CHAT = AI_PROVIDERS.payperq.endpoints.chat;
let server: Server;
let base = '';
const hits: string[] = [];
const hanging: ServerResponse[] = [];
/** The next sealed answer to send over the socket, in pieces. */
let sealed: { bytes: Uint8Array; nonce: string } | null = null;

beforeAll(async () => {
  server = createServer((req, res) => {
    hits.push(req.url ?? '');
    if (req.url === '/moved') {
      res.writeHead(302, { Location: '/elsewhere' });
      res.end();
      return;
    }
    if (req.url === '/hang') {
      hanging.push(res);
      return;
    }
    if (req.url === '/sealed' && sealed) {
      const { bytes, nonce } = sealed;
      res.writeHead(200, { 'Ehbp-Response-Nonce': nonce, 'Content-Type': 'application/octet-stream' });
      // Small writes, a moment apart, so the answer reaches the reader as many socket pieces.
      let at = 0;
      const next = () => {
        if (at >= bytes.length) return void res.end();
        res.write(bytes.subarray(at, at + 7));
        at += 7;
        setTimeout(next, 1);
      };
      next();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(
  () =>
    new Promise<void>((resolve) => {
      for (const res of hanging) res.destroy();
      if (server) server.close(() => resolve());
      else resolve();
    }),
);

async function refusal(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => null,
    (err: unknown) => err,
  );
}

describe('Node as a runtime for the provider code', () => {
  it('the options the code sends are exactly these, so dropping one fails here', () => {
    expect(SAFE_FETCH).toEqual({ redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
  });

  it('its own fetch accepts every option the code sends', async () => {
    // Node has no cookie jar and no page to take a referrer from, so this proves only that the
    // options are accepted (cache: 'no-store' included), not what they would hold back.
    const response = await fetch(`${base}/ok`, { method: 'POST', body: '{}', ...SAFE_FETCH });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('ok');
  });

  it('its own fetch refuses a redirect, for that reason, and never follows it, even when the call asked to follow', async () => {
    // As `call()` merges them (providers.ts): what the caller asked for first, SAFE_FETCH over it.
    const askedToFollow: RequestInit = { redirect: 'follow' };
    for (const init of [{ ...SAFE_FETCH }, { ...askedToFollow, ...SAFE_FETCH }]) {
      const before = hits.length;
      const err = await refusal(fetch(`${base}/moved`, init));
      expect(err).toBeInstanceOf(TypeError);
      expect(String((err as { cause?: unknown }).cause)).toMatch(/redirect/i);
      expect(hits.slice(before)).toEqual(['/moved']);
    }
  });

  it('its own fetch stops a call that never answers when the signal fires, and says it was aborted', async () => {
    const signal = AbortSignal.timeout(50);
    const err = await refusal(fetch(`${base}/hang`, { ...SAFE_FETCH, signal }));
    expect(signal.aborted).toBe(true);
    expect((err as Error).name).toMatch(/^(AbortError|TimeoutError)$/);
  });

  it('a PayPerQ answer sealed to the checked enclave opens when it comes over a real socket in many pieces', async () => {
    const ppq = await fakePpq({ answer: `data: {"choices":[{"delta":{"content":"${'שלום '.repeat(40)}"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n` });
    const viaSocket: FetchLike = async (url, init) => {
      const answer = await ppq.fetch(url, init);
      if (url !== CHAT) return answer;
      // The fake opened the sealed request and sealed its answer; the answer now travels over Node's own fetch.
      sealed = { bytes: new Uint8Array(await answer.arrayBuffer()), nonce: answer.headers.get('Ehbp-Response-Nonce') ?? '' };
      return fetch(`${base}/sealed`, { ...SAFE_FETCH, ...(init.signal ? { signal: init.signal } : {}) });
    };
    const marks: AttestedEncryption[] = [];
    let text = '';
    const answer = await sendChat({
      signal: new AbortController().signal,
      provider: 'payperq',
      model: 'openai/gpt-test',
      systemPrompt: '',
      messages: [{ role: 'user', content: 'שלום' }],
      apiKey: 'sk-ppq-secret',
      onDelta: (piece) => (text += piece),
      onAttestedEncryption: (kind) => marks.push(kind),
      fetch: viaSocket,
      now: new Date('2026-11-15T08:00:00Z'),
    });
    expect(answer.text).toBe('שלום '.repeat(40));
    expect(text).toBe(answer.text);
    expect(marks).toEqual(['sealed-to-attested-ppq-proxy']);
    expect(sealed?.bytes.length).toBeGreaterThan(7 * 10);
    expect(hits).toContain('/sealed');
  });

  it('a sealed answer changed on the way over a real socket is refused, never read as plain text', async () => {
    const ppq = await fakePpq();
    const viaSocket: FetchLike = async (url, init) => {
      const answer = await ppq.fetch(url, init);
      if (url !== CHAT) return answer;
      const bytes = new Uint8Array(await answer.arrayBuffer());
      bytes[bytes.length - 1] ^= 1;
      sealed = { bytes, nonce: answer.headers.get('Ehbp-Response-Nonce') ?? '' };
      return fetch(`${base}/sealed`, { ...SAFE_FETCH });
    };
    let text = '';
    const err = await refusal(sendChat({ signal: new AbortController().signal, provider: 'payperq', model: 'openai/gpt-test', systemPrompt: '', messages: [{ role: 'user', content: 'שלום' }], apiKey: 'sk-ppq-secret', onDelta: (piece) => (text += piece), fetch: viaSocket, now: new Date('2026-11-15T08:00:00Z') }));
    expect(err).toBeInstanceOf(AiError);
    expect((err as AiError).reason).toBe('not-verified');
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
