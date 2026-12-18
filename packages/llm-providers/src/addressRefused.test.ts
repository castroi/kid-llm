// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { fakePpq } from '../test/ppqEnclave';
import { PPQ_PUBLISHED_PCR_URL } from './catalog';
import { ADAPTERS, AiError, type ChatCall } from './providers';

// AWS's root is replaced by a test root for this file, so the fake enclave's attestation can be signed "by AWS".
vi.mock('./awsRoot', async (original) => ({ ...(await original<typeof import('./awsRoot')>()), AWS_NITRO_ROOT_DER_BASE64: (await import('../test/nitro')).TEST_ROOT_BASE64 }));
// As if the PCR0 file were left off the list of addresses the app calls (the mistake the list must never make).
vi.mock('./addresses', async (original) => {
  const real = await original<typeof import('./addresses')>();
  return { ...real, checkedAddress: (raw: string) => (raw === PPQ_PUBLISHED_PCR_URL ? null : real.checkedAddress(raw)) };
});

function chat(fetch: ChatCall['fetch']): ChatCall {
  return { model: 'openai/gpt-test', systemPrompt: '', messages: [{ role: 'user', content: 'שלום' }], apiKey: 'sk-ppq', signal: new AbortController().signal, fetch, webSearch: false, e2ee: false, onDelta: () => undefined, onAlive: () => undefined };
}

describe('an address left off the list', () => {
  it('ends the PayPerQ chat as a refusal (bad-request, never a dropped connection), with nothing sent to it and nothing of hers sent', async () => {
    const ppq = await fakePpq();
    const err = await ADAPTERS.payperq.streamChat(chat(ppq.fetch)).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(AiError);
    expect((err as AiError).reason).toBe('bad-request');
    expect(ppq.urls).not.toContain(PPQ_PUBLISHED_PCR_URL);
    expect(ppq.chats).toHaveLength(0);
  });
});
