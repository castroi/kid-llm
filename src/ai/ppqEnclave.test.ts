// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { NOW, nitroDocument, PCR0_HEX } from '../../packages/llm-providers/test/nitro';
import { AI_PROVIDERS, PPQ_PUBLISHED_PCR_URL } from '../../packages/llm-providers/src/catalog';
import type { FetchLike } from '../../packages/llm-providers/src/providers';
import { checkPpqEnclave } from './send';

vi.mock('../../packages/llm-providers/src/awsRoot', async (original) => ({ ...(await original<typeof import('../../packages/llm-providers/src/awsRoot')>()), AWS_NITRO_ROOT_DER_BASE64: (await import('../../packages/llm-providers/test/nitro')).TEST_ROOT_BASE64 }));

const ATTESTATION = AI_PROVIDERS.payperq.endpoints.attestation;
const PUBLISHED = PPQ_PUBLISHED_PCR_URL;

interface Options {
  /** The attestation answer's body, given the nonce asked with; or a status, or a network failure. */
  attestation?: ((nonceHex: string) => string) | number | 'network';
  published?: string | number | 'network';
}

function ppq(options: Options = {}) {
  const seen: { url: string; init: RequestInit }[] = [];
  const fetch: FetchLike = async (url, init) => {
    seen.push({ url, init });
    const answer = url.startsWith(`${ATTESTATION}?`) ? (options.attestation ?? ((nonce: string) => JSON.stringify({ attestation_document_b64: nitroDocument({ nonce: Uint8Array.from(nonce.match(/../g) ?? [], (p) => parseInt(p, 16)) }), hpke_public_key: 'ignored' }))) : url === PUBLISHED ? (options.published ?? JSON.stringify({ accepted_pcr0: [PCR0_HEX] })) : 404;
    if (answer === 'network') throw new TypeError('Load failed');
    if (typeof answer === 'number') return new Response('nope', { status: answer });
    const nonce = new URL(url, 'https://x').searchParams.get('nonce') ?? '';
    return new Response(typeof answer === 'function' ? answer(nonce) : answer, { status: 200 });
  };
  return { fetch, seen };
}

describe("checking PayPerQ's enclave", () => {
  it('asks for the attestation with a fresh 16-byte nonce and reads the published list, with no key and nothing else', async () => {
    const { fetch, seen } = ppq();
    const report = await checkPpqEnclave({ fetch, now: NOW });
    expect(report.failed).toBeNull();
    expect(report.published).toEqual([PCR0_HEX]);
    expect(report.nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(seen.map((s) => s.url.split('?')[0]).sort()).toEqual([ATTESTATION, PUBLISHED].sort());
    for (const { init } of seen) {
      expect(init.method).toBe('GET');
      expect(init.body).toBeUndefined();
      expect(init.headers).toBeUndefined();
      expect(init.credentials).toBe('omit');
    }
    expect(new URL(seen.find((s) => s.url.startsWith(ATTESTATION))?.url ?? 'https://x').searchParams.get('nonce')).toBe(report.nonce);
  });

  it('a new nonce every time', async () => {
    const first = await checkPpqEnclave({ fetch: ppq().fetch, now: NOW });
    const second = await checkPpqEnclave({ fetch: ppq().fetch, now: NOW });
    expect(first.nonce).not.toBe(second.nonce);
  });

  it('an attestation that cannot be had is a failed check at the first step, not a crash', async () => {
    for (const attestation of [500, 'network', () => 'not json', () => JSON.stringify({ other: 1 })] as const) {
      const report = await checkPpqEnclave({ fetch: ppq({ attestation }).fetch, now: NOW });
      expect(report.failed).toEqual({ step: 'document', why: 'PayPerQ gave no readable attestation' });
      expect(report.passed).toEqual([]);
    }
  });

  it('a published list that cannot be read fails the PCR0 step, after the signed steps passed', async () => {
    for (const published of [404, 'network', 'not json', JSON.stringify({ accepted_pcr0: [] })] as const) {
      const report = await checkPpqEnclave({ fetch: ppq({ published }).fetch, now: NOW });
      expect(report.published).toBeNull();
      expect(report.failed?.step).toBe('pcr0');
      expect(report.passed).toEqual(['document', 'chain', 'signature', 'nonce']);
    }
  });

  it('an attestation made for another nonce fails at the nonce', async () => {
    const report = await checkPpqEnclave({ fetch: ppq({ attestation: () => JSON.stringify({ attestation_document_b64: nitroDocument() }) }).fetch, now: NOW });
    expect(report.failed?.step).toBe('nonce');
  });

  it('a stop or a time-out is no result, not a failed check', async () => {
    const stopped = new AbortController();
    stopped.abort();
    await expect(checkPpqEnclave({ fetch: ppq().fetch, signal: stopped.signal, now: NOW })).rejects.toMatchObject({ reason: 'cancelled' });
    const never: FetchLike = (_url, init) => new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    await expect(checkPpqEnclave({ fetch: never, timeoutMs: 5, now: NOW })).rejects.toMatchObject({ reason: 'timeout' });
  });
});
