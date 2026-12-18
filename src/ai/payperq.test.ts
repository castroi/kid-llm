// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { fakePpq } from '../../packages/llm-providers/test/ppqEnclave';
import { AI_PROVIDERS, allEndpoints, canCheckKey, canDraw, modelsNeedKey, PPQ_PUBLISHED_PCR_URL } from '../../packages/llm-providers/src/catalog';
import { alwaysSearches, isRouterModel, modelsFor, sanitizePpqModels } from '../../packages/llm-providers/src/models';
import { AiError, MAX_MODELS_BODY_CHARS, MAX_SEALED_FRAME_BYTES, SAFE_FETCH, type FetchLike } from '../../packages/llm-providers/src/providers';
import { checkConnection, generateImage, listModels, sendChat, type ChatRequest } from './send';

// AWS's root is replaced by a test root for this file, so the fake enclave's attestation can be signed "by AWS".
vi.mock('../../packages/llm-providers/src/awsRoot', async (original) => ({ ...(await original<typeof import('../../packages/llm-providers/src/awsRoot')>()), AWS_NITRO_ROOT_DER_BASE64: (await import('../../packages/llm-providers/test/nitro')).TEST_ROOT_BASE64 }));

const KEY = 'sk-ppq-secret';
const CHAT = AI_PROVIDERS.payperq.endpoints.chat;
const MODELS = AI_PROVIDERS.payperq.endpoints.models;
const encoder = new TextEncoder();
const NOW = new Date('2026-11-15T08:00:00Z');

interface Recorded {
  url: string;
  init: RequestInit;
}

function sse(chunks: unknown[]): string {
  return [...chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`), ': PPQ routing receipt\n\n', 'data: [DONE]\n\n'].join('');
}

function fetchOnce(status: number, body: string): { fetch: FetchLike; calls: Recorded[] } {
  const calls: Recorded[] = [];
  return {
    calls,
    fetch: (url, init) => {
      calls.push({ url, init });
      return Promise.resolve(new Response(encoder.encode(body), { status }));
    },
  };
}

const text = (content: string, finish: string | null = null) => ({ choices: [{ delta: { content }, finish_reason: finish }] });

function request(fetch: FetchLike, patch: Partial<ChatRequest> = {}): ChatRequest {
  return { signal: new AbortController().signal, provider: 'payperq', model: 'openai/gpt-test', systemPrompt: '', messages: [{ role: 'user', content: 'שלום' }], apiKey: KEY, onDelta: () => undefined, fetch, now: NOW, ...patch };
}

/** An error's kind and detail, to compare as one: the detail is read only through `revealDetail`. */
const kind = (err: AiError) => ({ reason: err.reason, detail: err.revealDetail() });

async function reasonOf(promise: Promise<unknown>): Promise<AiError> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof AiError) return err;
    throw err;
  }
  throw new Error('expected a failure');
}

describe('PayPerQ in the catalog', () => {
  it('calls only its chat, models and attestation endpoints, and they are in the CSP list', () => {
    expect(Object.values(AI_PROVIDERS.payperq.endpoints).sort()).toEqual(['https://api.ppq.ai/attestation', 'https://api.ppq.ai/v1/chat/completions', 'https://api.ppq.ai/v1/models']);
    expect(allEndpoints()).toEqual(expect.arrayContaining(Object.values(AI_PROVIDERS.payperq.endpoints)));
  });

  it('draws only with a provider whose pictures can be checked', () => {
    expect(canDraw('venice')).toBe(true);
    expect(canDraw('payperq')).toBe(false);
  });
});

describe('PayPerQ chat', () => {
  it('checks the enclave, then sends the message sealed to its key, with the key and none of Venice’s fields', async () => {
    const ppq = await fakePpq({ answer: sse([text('שלום'), text(' לך', 'stop')]) });
    const pieces: string[] = [];
    const answer = await sendChat(request(ppq.fetch, { onDelta: (piece) => pieces.push(piece) }));
    expect(answer.text).toBe('שלום לך');
    expect(pieces).toEqual(['שלום', ' לך']);
    // The attestation and the published list first, then the chat call.
    expect(ppq.urls.map((url) => url.split('?')[0]).slice(0, 2).sort()).toEqual([AI_PROVIDERS.payperq.endpoints.attestation, PPQ_PUBLISHED_PCR_URL].sort());
    expect(ppq.urls.at(-1)).toBe(CHAT);
    expect(ppq.chats).toHaveLength(1);
    const [call] = ppq.chats;
    expect(call.headers).toEqual({ authorization: `Bearer ${KEY}`, 'content-type': 'application/json', 'ehbp-encapsulated-key': expect.stringMatching(/^[0-9a-f]{64}$/), 'x-request-id': expect.stringMatching(/^[0-9a-f]{32}$/) });
    // Nothing of hers in the clear on the wire.
    expect(new TextDecoder().decode(call.sent)).not.toContain('שלום');
    expect(new TextDecoder().decode(call.sent)).not.toContain('gpt-test');
    const body = call.body;
    expect(body.model).toBe('openai/gpt-test');
    expect(body.stream).toBe(true);
    expect(body).not.toHaveProperty('venice_parameters');
    expect(body).not.toHaveProperty('plugins');
    expect(body).not.toHaveProperty('tools');
    expect((body.messages as { role: string }[]).map((m) => m.role)).toEqual(['system', 'user']);
  });

  it('says the answer came sealed to PayPerQ’s enclave, never as Venice’s E2EE, only once it was opened', async () => {
    const onAttestedEncryption = vi.fn();
    await sendChat(request((await fakePpq()).fetch, { onAttestedEncryption }));
    expect(onAttestedEncryption).toHaveBeenCalledTimes(1);
    expect(onAttestedEncryption).toHaveBeenCalledWith('sealed-to-attested-ppq-proxy');
  });

  it('refuses a sealed answer cut short, between frames or inside one: a cut answer is never taken as whole', async () => {
    for (const cut of ['between frames', 'inside a frame'] as const) {
      const err = await reasonOf(sendChat(request((await fakePpq({ cut })).fetch)));
      expect(kind(err)).toEqual({ reason: 'not-verified', detail: 'the sealed answer ended before its end' });
    }
  });

  it('a sealed answer cut after a whole line still needs its end; one cut after its finish reason is whole', async () => {
    // Cut after a whole content line, before any end: refused. (The fake seals the answer in two
    // frames, split at its middle, and leaves out the second.)
    const noEnd = `data: ${JSON.stringify(text('שלום'))}\n\n`.padEnd(400, ' ') + `data: ${JSON.stringify(text(' לך'))}\n\ndata: [DONE]\n\n`;
    expect((await reasonOf(sendChat(request((await fakePpq({ answer: noEnd, cut: 'between frames' })).fetch)))).revealDetail()).toBe('the sealed answer ended before its end');
    // The finish reason in the first half: the cut loses only what came after it.
    const finished = `data: ${JSON.stringify(text('שלום', 'stop'))}\n\n`.padEnd(400, ' ') + `data: ${JSON.stringify({ usage: { total_tokens: 3 } })}\n\ndata: [DONE]\n\n`;
    expect((await sendChat(request((await fakePpq({ answer: finished, cut: 'between frames' })).fetch))).text).toBe('שלום');
    // An empty reason ends nothing.
    const empty = `data: ${JSON.stringify(text('שלום', ''))}\n\n`.padEnd(400, ' ') + `data: [DONE]\n\n`;
    expect((await reasonOf(sendChat(request((await fakePpq({ answer: empty, cut: 'between frames' })).fetch)))).reason).toBe('not-verified');
  });

  it('reads a sealed answer that arrives a few bytes at a time, length prefixes split across pieces', async () => {
    for (const drip of [1, 3, 7]) {
      expect((await sendChat(request((await fakePpq({ answer: sse([text('שלום'), text(' לך', 'stop')]), drip })).fetch))).text).toBe('שלום לך');
    }
    expect((await reasonOf(sendChat(request((await fakePpq({ frameLength: MAX_SEALED_FRAME_BYTES + 1, drip: 2 })).fetch)))).revealDetail()).toBe('the answer could not be opened');
  });

  it('a frame that does not open is a failed seal, not a cut connection (which would be asked again)', async () => {
    expect(kind(await reasonOf(sendChat(request((await fakePpq({ tamper: true })).fetch))))).toEqual({ reason: 'not-verified', detail: 'the answer could not be opened' });
  });

  it('refuses a response nonce of the wrong length, and a frame claiming more than the limit before it is gathered', async () => {
    expect((await reasonOf(sendChat(request((await fakePpq({ shortNonce: true })).fetch)))).reason).toBe('not-verified');
    expect(kind(await reasonOf(sendChat(request((await fakePpq({ frameLength: MAX_SEALED_FRAME_BYTES + 1 })).fetch))))).toEqual({ reason: 'not-verified', detail: 'the answer could not be opened' });
  });

  it('sends nothing of hers when the enclave check does not pass', async () => {
    // Each case with the step it must fail at, so a case can't pass by failing earlier.
    const cases = [
      { options: { attestation: 503 }, step: 'document' },
      { options: { attestation: { pcr0: new Uint8Array(48).fill(0xbb) } }, step: 'pcr0' },
      { options: { published: 'not json' }, step: 'pcr0' },
      { options: { attestation: { nonce: new Uint8Array(16) } }, step: 'nonce' },
      { options: { attestation: { publicKey: null } }, step: 'key' },
      { options: { attestation: { publicKey: new Uint8Array(31).fill(7) } }, step: 'key' },
    ];
    for (const { options, step } of cases) {
      const ppq = await fakePpq(options);
      const onAttestedEncryption = vi.fn();
      const err = await reasonOf(sendChat(request(ppq.fetch, { onAttestedEncryption })));
      expect(err.reason).toBe('not-verified');
      expect(err.revealDetail(), step).toMatch(new RegExp(`^PayPerQ's enclave, ${step}: `));
      expect(ppq.chats).toHaveLength(0);
      expect(ppq.urls).not.toContain(CHAT);
      expect(onAttestedEncryption).not.toHaveBeenCalled();
    }
  });

  it('refuses an answer that came back unsealed, and shows none of it', async () => {
    const deltas: string[] = [];
    const err = await reasonOf(sendChat(request((await fakePpq({ plainAnswer: true })).fetch, { onDelta: (d) => deltas.push(d) })));
    expect(kind(err)).toEqual({ reason: 'not-verified', detail: 'the answer came back unsealed' });
    expect(deltas).toEqual([]);
  });

  it('turns on the web plugin in search mode, and keeps the sites the answer came from', async () => {
    const annotations = [
      { type: 'url_citation', url_citation: { url: 'https://he.wikipedia.org/wiki/x', title: 'a title she never sees' } },
      { type: 'url_citation', url_citation: { url: 'http://plain.example.com/' } },
      { type: 'something_else', url: 'https://other.example.org/' },
      { type: 'url_citation', url_citation: { url: 'https://www.example.org/page' } },
    ];
    const ppq = await fakePpq({ answer: sse([{ choices: [{ delta: { content: 'תשובה', annotations } }] }]) });
    const answer = await sendChat(request(ppq.fetch, { webSearch: true }));
    expect(ppq.chats[0].body.plugins).toEqual([{ id: 'web', max_results: 5 }]);
    expect(answer.sources).toEqual([{ url: 'https://he.wikipedia.org/wiki/x' }, { url: 'https://www.example.org/page' }]);
  });

  it('keeps no sources outside search mode', async () => {
    const annotations = [{ type: 'url_citation', url_citation: { url: 'https://he.wikipedia.org/' } }];
    const ppq = await fakePpq({ answer: sse([{ choices: [{ delta: { content: 'תשובה', annotations } }] }]) });
    expect((await sendChat(request(ppq.fetch))).sources).toBeUndefined();
  });

  it('asks for zero data retention only for a model tagged zdr, search calls too', async () => {
    const plain = await fakePpq();
    await sendChat(request(plain.fetch));
    expect(plain.chats[0].body.provider).toBeUndefined();
    const zdr = await fakePpq();
    await sendChat(request(zdr.fetch, { zdr: true, webSearch: true }));
    expect(zdr.chats[0].body.provider).toEqual({ zdr: true });
  });

  it('refuses Claude Opus 4.8 searching with zero data retention, which PayPerQ would drop, and sends nothing', async () => {
    for (const model of ['anthropic/claude-opus-4.8', 'claude-opus-4-8', 'Anthropic/Claude-Opus-4.8', 'anthropic/claude-opus-4.8:online', 'opus-4.8', 'claude-4.8-opus-20260101', '~anthropic/claude-opus-latest', 'anthropic/claude-opus']) {
      const ppq = await fakePpq();
      expect((await reasonOf(sendChat(request(ppq.fetch, { model, zdr: true, webSearch: true })))).reason).toBe('bad-request');
      expect(ppq.urls).toHaveLength(0);
    }
    // A model that searches on every call counts as searching, even when the call doesn't ask to.
    const online = await fakePpq();
    expect((await reasonOf(sendChat(request(online.fetch, { model: 'anthropic/claude-opus-4.8:online', zdr: true })))).reason).toBe('bad-request');
    expect(online.urls).toHaveLength(0);
    const plain = await fakePpq();
    await sendChat(request(plain.fetch, { model: 'anthropic/claude-opus-4.8', zdr: true }));
    expect(plain.chats[0].body.provider).toEqual({ zdr: true });
    for (const model of ['anthropic/claude-opus-4.81', 'claude-opus-4.5', 'anthropic/claude-sonnet-4.8', 'claude-opus-14.8']) {
      const other = await fakePpq();
      await sendChat(request(other.fetch, { model, zdr: true, webSearch: true }));
      expect(other.chats[0].body.provider).toEqual({ zdr: true });
    }
  });

  it('refuses an end-to-end encrypted call and sends nothing', async () => {
    const ppq = await fakePpq();
    const err = await reasonOf(sendChat(request(ppq.fetch, { e2ee: true })));
    expect(err.reason).toBe('bad-request');
    expect(ppq.urls).toHaveLength(0);
  });

  it("hands over PayPerQ's routing receipt from inside the sealed answer, then that a signature line came", async () => {
    const receipt = { v: 3, request_id: 'r1', request_id_source: 'enclave', requested_model: 'openai/gpt-test', upstream: 'api.openai.com', route: 'direct', provider: 'openai', upstream_status: 200, served_status: 200, skipped: [], failed: [], upstream_selects_provider: false };
    const answer = [': PPQ.AI PROCESSING\n\n', `: ppq-routing-receipt ${JSON.stringify(receipt)}\r\n\r\n`, ': ppq-routing-receipt-sig {"alg":"ECDSA-SHA256","sig":"x"}\n\n', `data: ${JSON.stringify(text('שלום'))}\n\n`, 'data: [DONE]\n\n'].join('');
    const seen: unknown[] = [];
    const deltas: string[] = [];
    const ppq = await fakePpq({ answer });
    const result = await sendChat(request(ppq.fetch, { onReceipt: (r) => seen.push(r), onDelta: (d) => deltas.push(d) }));
    expect(result.text).toBe('שלום');
    // A fresh random id goes with the call, and the receipt keeps it to compare.
    const sentId = ppq.chats[0].headers['x-request-id'];
    expect(sentId).toMatch(/^[0-9a-f]{32}$/);
    expect(seen[0]).toMatchObject({ sentRequestId: sentId });
    expect(deltas).toEqual(['שלום']);
    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatchObject({ signatureSent: false, fields: { v: 3, upstream: 'api.openai.com', provider: 'openai', request_id_source: 'enclave' } });
    expect(seen[1]).toMatchObject({ signatureSent: true });
  });

  it('sends a new request id with every call, and nothing of hers in it', async () => {
    const ppq = await fakePpq();
    await sendChat(request(ppq.fetch));
    await sendChat(request(ppq.fetch));
    const [first, second] = ppq.chats.map((c) => c.headers['x-request-id']);
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    expect(second).toMatch(/^[0-9a-f]{32}$/);
    expect(second).not.toBe(first);
  });

  it('a stream with no receipt, or one it cannot read, hands over none', async () => {
    const onReceipt = vi.fn();
    await sendChat(request((await fakePpq({ answer: sse([text('שלום')]) })).fetch, { onReceipt }));
    await sendChat(request((await fakePpq({ answer: `: ppq-routing-receipt {broken\n\n${sse([text('שלום')])}` })).fetch, { onReceipt }));
    expect(onReceipt).not.toHaveBeenCalled();
  });

  it('says why a call failed, without the key', async () => {
    const ppq = await fakePpq({ status: 402, errorBody: JSON.stringify({ error: { message: `no credit for ${KEY}` } }) });
    const err = await reasonOf(sendChat(request(ppq.fetch)));
    expect(err.reason).toBe('no-credit');
    expect(err.revealDetail()).toBe('402 no credit for ••••');
  });
});

describe('PayPerQ models, key check and pictures', () => {
  const LIST = {
    object: 'list',
    data: [
      {
        id: 'openai/gpt-test',
        type: 'chat',
        name: 'GPT Test',
        privacyLevel: 'zdr',
        architecture: { input_modalities: ['text', 'image'] },
        supported_parameters: ['tools', 'temperature'],
        pricing: { type: 'per_token', currency: 'USD', input_per_1M_tokens: 1.25, output_per_1M_tokens: 10, cache_read_per_1M_tokens: 0.125, cache_write_per_1M_tokens: null },
      },
      { id: 'private/glm-test', type: 'chat', name: 'GLM', privacyLevel: 'e2e', architecture: { input_modalities: ['text'] }, pricing: { input_per_1M_tokens: 2 } },
      { id: 'x/model-abliterated', type: 'chat', name: 'Free', privacyLevel: 'anon', architecture: { input_modalities: ['text'] } },
      { id: 'auto', type: 'chat', name: 'Auto', description: 'picks a model' },
      { id: 'google/paint', type: 'image', name: 'Paint', architecture: { input_modalities: ['text'] } },
      { id: 'has space', type: 'chat', architecture: { input_modalities: ['text'] } },
    ],
  };

  it('reads the chat models, their tags and their prices', () => {
    const models = sanitizePpqModels(LIST);
    expect(models.map((m) => m.id)).toEqual(['openai/gpt-test', 'private/glm-test', 'x/model-abliterated']);
    expect(models[0]).toEqual({
      id: 'openai/gpt-test',
      name: 'GPT Test',
      kind: 'text',
      privacy: 'zdr',
      uncensored: false,
      tee: false,
      e2ee: false,
      webSearch: true,
      vision: true,
      functionCalling: true,
      maxImages: 1,
      price: { min: 0.125, max: 10 },
    });
    expect(models[1]).toMatchObject({ privacy: 'private', tee: true, e2ee: false, vision: false, functionCalling: false, price: { min: 2, max: 2 } });
    expect(models[2]).toMatchObject({ privacy: 'anonymized', uncensored: true, price: null });
  });

  it('gives nothing for an answer that is not a list', () => {
    expect(sanitizePpqModels(null)).toEqual([]);
    expect(sanitizePpqModels({ data: 'x' })).toEqual([]);
  });

  it('asks for the list of chat models without the key', async () => {
    const { fetch, calls } = fetchOnce(200, JSON.stringify(LIST));
    const models = await listModels('payperq', KEY, { fetch });
    expect(models).toHaveLength(3);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${MODELS}?type=chat`);
    expect(calls[0].init).toMatchObject({ method: 'GET', ...SAFE_FETCH });
    expect(calls[0].init.headers).toBeUndefined();
  });

  it('checks only that PayPerQ can be reached: it has no call that checks a key', async () => {
    expect(canCheckKey('payperq')).toBe(false);
    expect(canCheckKey('venice')).toBe(true);
    const { fetch, calls } = fetchOnce(200, JSON.stringify(LIST));
    expect(await checkConnection('payperq', KEY, { fetch })).toBeNull();
    expect(calls[0].url).toBe(`${MODELS}?type=chat`);
    expect(calls[0].init.headers).toBeUndefined();
  });

  it('never draws, and sends nothing for a picture', async () => {
    const { fetch, calls } = fetchOnce(200, '');
    const err = await reasonOf(generateImage({ provider: 'payperq', model: 'google/paint', prompt: 'a cat', apiKey: KEY, fetch }));
    expect(err.reason).toBe('refused');
    expect(calls).toHaveLength(0);
  });
});

describe('PayPerQ: what the review asked for', () => {
  const entry = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: 'chat', name: id, architecture: { input_modalities: ['text'] }, ...extra });

  it('leaves out routers, which pick another model per call, even when they look like a model', () => {
    const models = sanitizePpqModels({ data: [entry('auto'), entry('openrouter/auto'), entry('Auto'), entry('autoclaw/balanced'), entry('autorouter/eco'), entry('ppq/free'), entry('~openrouter/auto'), entry('openai/gpt-auto-pilot'), entry('ok/model')] });
    expect(models.map((m) => m.id)).toEqual(['openai/gpt-auto-pilot', 'ok/model']);
    expect(isRouterModel('auto')).toBe(true);
    expect(isRouterModel('openrouter/auto')).toBe(true);
    expect(isRouterModel('auto:free')).toBe(true);
    expect(isRouterModel('autopilot')).toBe(false);
    expect(isRouterModel('autoclaw/balanced')).toBe(true);
    expect(isRouterModel('autorouter/eco')).toBe(true);
    expect(isRouterModel('AutoRouter/Premium')).toBe(true);
    expect(isRouterModel('autoclawd/model')).toBe(false);
    expect(isRouterModel('vendor/autoclaw')).toBe(false);
    expect(isRouterModel('ppq/free')).toBe(true);
    expect(isRouterModel('OpenRouter/Free')).toBe(true);
    expect(isRouterModel('~openrouter/auto')).toBe(true);
    expect(isRouterModel('~autorouter/eco')).toBe(true);
    expect(isRouterModel('meta-llama/llama-3.3-70b:free')).toBe(false);
    expect(isRouterModel('openrouter/free-model')).toBe(false);
    expect(isRouterModel('~~openrouter/auto')).toBe(true);
    expect(isRouterModel('~ openrouter/auto')).toBe(true);
    expect(isRouterModel('openrouter/free:nitro')).toBe(true);
    // Fails closed: any suffix after ':', even an empty one, and the smart routers on their own.
    expect(isRouterModel('openrouter/free:')).toBe(true);
    expect(isRouterModel('openrouter/free:a.b')).toBe(true);
    expect(isRouterModel('auto:x.y')).toBe(true);
    expect(isRouterModel('autoclaw')).toBe(true);
    expect(isRouterModel('AutoRouter')).toBe(true);
    // Real models that only look alike are still called.
    expect(isRouterModel('autocoder/x')).toBe(false);
    expect(isRouterModel('vendor/auto-mini')).toBe(false);
    expect(isRouterModel('openrouter/free/x')).toBe(false);
  });

  it('marks as uncensored the names of models that rarely refuse', () => {
    const models = sanitizePpqModels({ data: [entry('x/dolphin-3'), entry('nous/hermes-4'), entry('y/plain', { owned_by: 'NoRefusal Labs' }), entry('z/roleplay-13b'), entry('openai/gpt-test')] });
    expect(models.map((m) => [m.id, m.uncensored])).toEqual([
      ['x/dolphin-3', true],
      ['nous/hermes-4', true],
      ['y/plain', true],
      ['z/roleplay-13b', true],
      ['openai/gpt-test', false],
    ]);
  });

  it('keeps each model once, only chat models, and reads a missing list of parameters as none', () => {
    const models = sanitizePpqModels({ data: [entry('a/one'), entry('a/one'), { ...entry('a/two'), type: undefined }, { ...entry('a/three'), supported_parameters: 'tools' }, 'junk', null] });
    expect(models.map((m) => m.id)).toEqual(['a/one', 'a/three']);
    expect(models[1].functionCalling).toBe(false);
  });

  it('offers a model that always searches only for search mode', () => {
    expect(alwaysSearches('perplexity/sonar-pro')).toBe(true);
    expect(alwaysSearches('openai/gpt-x:online')).toBe(true);
    expect(alwaysSearches('openai/gpt-x')).toBe(false);
    const models = sanitizePpqModels({ data: [entry('perplexity/sonar-pro'), entry('openai/gpt-x')] });
    expect(modelsFor('search', models, false).map((m) => m.id)).toEqual(['perplexity/sonar-pro', 'openai/gpt-x']);
    expect(modelsFor('chat', models, false).map((m) => m.id)).toEqual(['openai/gpt-x']);
    expect(modelsFor('math', models, true).map((m) => m.id)).toEqual(['openai/gpt-x']);
  });

  it('loads the list with no key at all, since it takes none', async () => {
    expect(modelsNeedKey('payperq')).toBe(false);
    expect(modelsNeedKey('venice')).toBe(true);
    const { fetch, calls } = fetchOnce(200, JSON.stringify({ data: [entry('a/one')] }));
    expect(await listModels('payperq', '  ', { fetch })).toHaveLength(1);
    expect(calls[0].init.headers).toBeUndefined();
  });

  it('says why the list did not come', async () => {
    const down = fetchOnce(503, JSON.stringify({ error: { message: 'busy' } }));
    expect(kind(await reasonOf(listModels('payperq', '', { fetch: down.fetch })))).toEqual({ reason: 'provider-down', detail: '503 busy' });
    const garbled = fetchOnce(200, '{not json');
    expect(kind(await reasonOf(listModels('payperq', '', { fetch: garbled.fetch })))).toEqual({ reason: 'bad-response', detail: 'models list unreadable' });
    const huge = fetchOnce(200, `{"data":"${'x'.repeat(MAX_MODELS_BODY_CHARS + 10)}"}`);
    expect(kind(await reasonOf(listModels('payperq', '', { fetch: huge.fetch })))).toEqual({ reason: 'bad-response', detail: 'models list too long' });
    const offline: FetchLike = () => Promise.reject(new TypeError('Load failed'));
    expect((await reasonOf(listModels('payperq', '', { fetch: offline }))).reason).toBe('network');
  });

  it('sends the tools that are on as functions, never tool_choice, and a picture inside the request', async () => {
    const tools = [{ server: 'https://transit.foondy.uk/mcp', token: '', spec: { name: 'next_bus', description: 'Next bus', parameters: { type: 'object', properties: {} } } }];
    const ppq = await fakePpq({ answer: sse([text('ok')]) });
    await sendChat(request(ppq.fetch, { tools }));
    const body = ppq.chats[0].body;
    expect(body.tools).toEqual([{ type: 'function', function: { name: 'next_bus', description: 'Next bus', parameters: { type: 'object', properties: {} } } }]);
    expect(body).not.toHaveProperty('tool_choice');

    const withPicture = await fakePpq({ answer: sse([text('a cat')]) });
    const picture = { kind: 'image' as const, number: 1, bytes: new Uint8Array([0xff, 0xd8, 0xff]).buffer };
    await sendChat(request(withPicture.fetch, { messages: [{ role: 'user', content: 'what is this?', files: [picture] }] }));
    const sent = withPicture.chats[0].body as { messages: { content: unknown }[] };
    const parts = sent.messages[sent.messages.length - 1].content as { type: string }[];
    expect(parts.map((part) => part.type)).toEqual(['text', 'text', 'image_url']);
  });

  it('ignores annotations that are not citations', async () => {
    const annotations = [null, 'https://he.wikipedia.org/', { type: 'url_citation' }, { type: 'url_citation', url_citation: 'https://he.wikipedia.org/' }, { type: 'url_citation', url_citation: { url: 'https://example.org/' } }];
    const ppq = await fakePpq({ answer: sse([{ choices: [{ delta: { content: 'x', annotations } }] }, { choices: [{ delta: { content: 'y', annotations: 'not a list' } }] }]) });
    expect((await sendChat(request(ppq.fetch, { webSearch: true }))).sources).toEqual([{ url: 'https://example.org/' }]);
  });
});
