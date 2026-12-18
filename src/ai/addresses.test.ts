// @vitest-environment node
import { bytesToHex } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';
import { CALLED_ADDRESSES, checkedAddress } from './addresses';
import { AI_PROVIDERS, PPQ_PUBLISHED_PCR_URL } from './catalog';
import { attestationNonce } from './e2ee';
import { ADAPTERS, AiError, type FetchLike } from './providers';

const V = AI_PROVIDERS.venice.endpoints;
const P = AI_PROVIDERS.payperq.endpoints;
const NONCE_32 = attestationNonce();
const NONCE_16 = bytesToHex(crypto.getRandomValues(new Uint8Array(16)));

/** Every address as the app builds it. */
const BUILT = [
  V.chat,
  V.check,
  V.image,
  `${V.models}?type=text`,
  `${V.models}?type=image`,
  `${V.attestation}?model=${encodeURIComponent('e2ee-qwen-2-5-7b-p')}&nonce=${NONCE_32}`,
  `${V.attestation}?model=${encodeURIComponent('vendor/model:v1;x&y=z?#%')}&nonce=${NONCE_32}`,
  P.chat,
  `${P.models}?type=chat`,
  `${P.attestation}?nonce=${NONCE_16}`,
  PPQ_PUBLISHED_PCR_URL,
];

describe('the addresses the app calls', () => {
  it('lets through every address exactly as the app builds it, unchanged', () => {
    for (const address of BUILT) expect(checkedAddress(address), address).toBe(address);
  });

  it('refuses look-alikes: another host, scheme, port, user, fragment, path or query', () => {
    const refused = [
      'https://api.ppq.ai.evil.com/v1/chat/completions',
      'https://evil.com/https://api.ppq.ai/v1/chat/completions',
      'https://api.ppq.ai./v1/chat/completions',
      'http://api.ppq.ai/v1/chat/completions',
      'https://api.ppq.ai:443/v1/chat/completions',
      'https://api.ppq.ai:8443/v1/chat/completions',
      'https://user:pass@api.ppq.ai/v1/chat/completions',
      'https://user@api.ppq.ai/v1/chat/completions',
      `${P.chat}#x`,
      `${P.chat}#`,
      `${P.chat}?`,
      `${P.chat}?a=b`,
      `${P.chat}/`,
      'https://api.ppq.ai/v1/chat/completions/../completions',
      'https://api.ppq.ai/v1/chat/%63ompletions',
      'https://API.ppq.ai/v1/chat/completions',
      'https://api.ppq.ai/v1/chat',
      'https://api.ppq.ai/v1/chat/completionsX',
      `${P.models}?type=text`,
      `${P.models}?type=chat&type=chat`,
      `${P.models}?type=chat&extra=1`,
      `${P.models}?%74ype=chat`,
      `${P.models}`,
      `${V.models}?type=video`,
      `${V.models}?type=TEXT`,
      `${P.attestation}?nonce=${NONCE_32}`,
      `${P.attestation}?nonce=${NONCE_16.toUpperCase()}`,
      `${P.attestation}?nonce=${NONCE_16}&model=x`,
      `${V.attestation}?nonce=${NONCE_32}&model=m`,
      `${V.attestation}?model=m&nonce=${NONCE_16}`,
      `${V.attestation}?model=m;x&nonce=${NONCE_32}`,
      `${V.attestation}?model=a%20b&nonce=${NONCE_32}`,
      `${V.attestation}?model=&nonce=${NONCE_32}`,
      PPQ_PUBLISHED_PCR_URL.replace('/main/', '/other-branch/'),
      `${PPQ_PUBLISHED_PCR_URL}?x=1`,
      'https://raw.githubusercontent.com/PayPerQ/ppq-enclave-proxy/main/attestation/other.json',
      // Forms the URL parser cleans up, which must never pass as the address they clean up to.
      'https://api.ppq.ai/v1/chat/com\tpletions',
      `${P.chat}\n`,
      ` ${P.chat}`,
      'https:\\\\api.ppq.ai\\v1\\chat\\completions',
      'HTTPS://api.ppq.ai/v1/chat/completions',
      'https://api.ppq.ai/v1/chat/./completions',
      'https://xn--pi-0ma.ppq.ai/v1/chat/completions',
      'not an address',
      '',
    ];
    for (const address of refused) expect(checkedAddress(address), address).toBeNull();
  });

  it('holds only https addresses with no query of their own', () => {
    for (const { url } of CALLED_ADDRESSES) {
      const parsed = new URL(url);
      expect(parsed.protocol).toBe('https:');
      expect(`${parsed.origin}${parsed.pathname}`).toBe(url);
    }
  });
});

describe('a provider call', () => {
  it('the fetch passed in gets the address exactly as checked', async () => {
    const urls: string[] = [];
    const fetch: FetchLike = (url) => {
      urls.push(url);
      return Promise.reject(new Error('offline'));
    };
    const err = await ADAPTERS.venice.listModels({ apiKey: 'sk-test', signal: new AbortController().signal, fetch }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(AiError);
    expect((err as AiError).reason).toBe('network');
    expect(urls.sort()).toEqual([`${V.models}?type=image`, `${V.models}?type=text`]);
  });
});
