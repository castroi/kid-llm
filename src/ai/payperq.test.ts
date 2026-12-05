// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { AI_PROVIDERS, allEndpoints, canCheckKey, canDraw, modelsNeedKey } from './catalog';
import { alwaysSearches, isRouterModel, modelsFor, sanitizePpqModels } from './models';
import { AiError, MAX_MODELS_BODY_CHARS, SAFE_FETCH, type FetchLike } from './providers';
import { checkConnection, generateImage, listModels, sendChat, type ChatRequest } from './send';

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
  return { provider: 'payperq', model: 'openai/gpt-test', systemPrompt: '', messages: [{ role: 'user', content: 'שלום' }], apiKey: KEY, onDelta: () => undefined, fetch, now: NOW, ...patch };
}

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
  it('calls only its chat, models and attestation endpoints and its published PCR0 list, and they are in the CSP list', () => {
    expect(Object.values(AI_PROVIDERS.payperq.endpoints).sort()).toEqual([
      'https://api.ppq.ai/attestation',
      'https://api.ppq.ai/v1/chat/completions',
      'https://api.ppq.ai/v1/models',
      'https://raw.githubusercontent.com/PayPerQ/ppq-enclave-proxy/main/attestation/published-pcr.json',
    ]);
    expect(allEndpoints()).toEqual(expect.arrayContaining(Object.values(AI_PROVIDERS.payperq.endpoints)));
  });

  it('draws only with a provider whose pictures can be checked', () => {
    expect(canDraw('venice')).toBe(true);
    expect(canDraw('payperq')).toBe(false);
  });
});

describe('PayPerQ chat', () => {
  it('streams an answer from its chat endpoint with the key, and none of Venice’s fields', async () => {
    const { fetch, calls } = fetchOnce(200, sse([text('שלום'), text(' לך', 'stop')]));
    const pieces: string[] = [];
    const answer = await sendChat(request(fetch, { onDelta: (piece) => pieces.push(piece) }));
    expect(answer.text).toBe('שלום לך');
    expect(pieces).toEqual(['שלום', ' לך']);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(CHAT);
    expect(calls[0].init).toMatchObject({ method: 'POST', ...SAFE_FETCH });
    expect(calls[0].init.headers).toEqual({ Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' });
    const body = JSON.parse(String(calls[0].init.body)) as Record<string, unknown>;
    expect(body.model).toBe('openai/gpt-test');
    expect(body.stream).toBe(true);
    expect(body).not.toHaveProperty('venice_parameters');
    expect(body).not.toHaveProperty('plugins');
    expect(body).not.toHaveProperty('tools');
    expect((body.messages as { role: string }[]).map((m) => m.role)).toEqual(['system', 'user']);
  });

  it('turns on the web plugin in search mode, and keeps the sites the answer came from', async () => {
    const annotations = [
      { type: 'url_citation', url_citation: { url: 'https://he.wikipedia.org/wiki/x', title: 'a title she never sees' } },
      { type: 'url_citation', url_citation: { url: 'http://plain.example.com/' } },
      { type: 'something_else', url: 'https://other.example.org/' },
      { type: 'url_citation', url_citation: { url: 'https://www.example.org/page' } },
    ];
    const { fetch, calls } = fetchOnce(200, sse([{ choices: [{ delta: { content: 'תשובה', annotations } }] }]));
    const answer = await sendChat(request(fetch, { webSearch: true }));
    const body = JSON.parse(String(calls[0].init.body)) as Record<string, unknown>;
    expect(body.plugins).toEqual([{ id: 'web', max_results: 5 }]);
    expect(answer.sources).toEqual([{ url: 'https://he.wikipedia.org/wiki/x' }, { url: 'https://www.example.org/page' }]);
  });

  it('keeps no sources outside search mode', async () => {
    const annotations = [{ type: 'url_citation', url_citation: { url: 'https://he.wikipedia.org/' } }];
    const { fetch } = fetchOnce(200, sse([{ choices: [{ delta: { content: 'תשובה', annotations } }] }]));
    expect((await sendChat(request(fetch))).sources).toBeUndefined();
  });

  it('refuses an end-to-end encrypted call and sends nothing', async () => {
    const { fetch, calls } = fetchOnce(200, sse([text('x')]));
    const err = await reasonOf(sendChat(request(fetch, { e2ee: true })));
    expect(err.reason).toBe('bad-request');
    expect(calls).toHaveLength(0);
  });

  it("hands over PayPerQ's routing receipt from the stream, then that a signature line came, and the answer is unchanged", async () => {
    const receipt = { v: 3, request_id: 'r1', request_id_source: 'enclave', requested_model: 'openai/gpt-test', upstream: 'api.openai.com', route: 'direct', provider: 'openai', upstream_status: 200, served_status: 200, skipped: [], failed: [], upstream_selects_provider: false };
    const body = [': PPQ.AI PROCESSING\n\n', `: ppq-routing-receipt ${JSON.stringify(receipt)}\r\n\r\n`, ': ppq-routing-receipt-sig {"alg":"ECDSA-SHA256","sig":"x"}\n\n', `data: ${JSON.stringify(text('שלום'))}\n\n`, 'data: [DONE]\n\n'].join('');
    const seen: unknown[] = [];
    const deltas: string[] = [];
    const answer = await sendChat(request(fetchOnce(200, body).fetch, { onReceipt: (r) => seen.push(r), onDelta: (d) => deltas.push(d) }));
    expect(answer.text).toBe('שלום');
    expect(deltas).toEqual(['שלום']);
    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatchObject({ signatureSent: false, fields: { v: 3, upstream: 'api.openai.com', provider: 'openai', request_id_source: 'enclave' } });
    expect(seen[1]).toMatchObject({ signatureSent: true });
  });

  it('a stream with no receipt, or one it cannot read, hands over none', async () => {
    const onReceipt = vi.fn();
    await sendChat(request(fetchOnce(200, sse([text('שלום')])).fetch, { onReceipt }));
    await sendChat(request(fetchOnce(200, `: ppq-routing-receipt {broken\n\n${sse([text('שלום')])}`).fetch, { onReceipt }));
    expect(onReceipt).not.toHaveBeenCalled();
  });

  it('says why a call failed, without the key', async () => {
    const { fetch } = fetchOnce(402, JSON.stringify({ error: { message: `no credit for ${KEY}` } }));
    const err = await reasonOf(sendChat(request(fetch)));
    expect(err.reason).toBe('no-credit');
    expect(err.detail).toBe('402 no credit for ••••');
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
      privacy: 'private',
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
    const models = sanitizePpqModels({ data: [entry('auto'), entry('openrouter/auto'), entry('Auto'), entry('openai/gpt-auto-pilot'), entry('ok/model')] });
    expect(models.map((m) => m.id)).toEqual(['openai/gpt-auto-pilot', 'ok/model']);
    expect(isRouterModel('auto')).toBe(true);
    expect(isRouterModel('openrouter/auto')).toBe(true);
    expect(isRouterModel('auto:free')).toBe(true);
    expect(isRouterModel('autopilot')).toBe(false);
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
    expect(await reasonOf(listModels('payperq', '', { fetch: down.fetch }))).toMatchObject({ reason: 'provider-down', detail: '503 busy' });
    const garbled = fetchOnce(200, '{not json');
    expect(await reasonOf(listModels('payperq', '', { fetch: garbled.fetch }))).toMatchObject({ reason: 'bad-response', detail: 'models list unreadable' });
    const huge = fetchOnce(200, `{"data":"${'x'.repeat(MAX_MODELS_BODY_CHARS + 10)}"}`);
    expect(await reasonOf(listModels('payperq', '', { fetch: huge.fetch }))).toMatchObject({ reason: 'bad-response', detail: 'models list too long' });
    const offline: FetchLike = () => Promise.reject(new TypeError('Load failed'));
    expect((await reasonOf(listModels('payperq', '', { fetch: offline }))).reason).toBe('network');
  });

  it('sends the tools that are on as functions, never tool_choice, and a picture inside the request', async () => {
    const tools = [{ server: 'https://transit.foondy.uk/mcp', token: '', spec: { name: 'next_bus', description: 'Next bus', parameters: { type: 'object', properties: {} } } }];
    const { fetch, calls } = fetchOnce(200, sse([text('ok')]));
    await sendChat(request(fetch, { tools }));
    const body = JSON.parse(String(calls[0].init.body)) as Record<string, unknown>;
    expect(body.tools).toEqual([{ type: 'function', function: { name: 'next_bus', description: 'Next bus', parameters: { type: 'object', properties: {} } } }]);
    expect(body).not.toHaveProperty('tool_choice');

    const withPicture = fetchOnce(200, sse([text('a cat')]));
    const picture = { kind: 'image' as const, number: 1, bytes: new Uint8Array([0xff, 0xd8, 0xff]).buffer };
    await sendChat(request(withPicture.fetch, { messages: [{ role: 'user', content: 'what is this?', files: [picture] }] }));
    const sent = JSON.parse(String(withPicture.calls[0].init.body)) as { messages: { content: unknown }[] };
    const parts = sent.messages[sent.messages.length - 1].content as { type: string }[];
    expect(parts.map((part) => part.type)).toEqual(['text', 'text', 'image_url']);
  });

  it('ignores annotations that are not citations', async () => {
    const annotations = [null, 'https://he.wikipedia.org/', { type: 'url_citation' }, { type: 'url_citation', url_citation: 'https://he.wikipedia.org/' }, { type: 'url_citation', url_citation: { url: 'https://example.org/' } }];
    const { fetch } = fetchOnce(200, sse([{ choices: [{ delta: { content: 'x', annotations } }] }, { choices: [{ delta: { content: 'y', annotations: 'not a list' } }] }]));
    expect((await sendChat(request(fetch, { webSearch: true }))).sources).toEqual([{ url: 'https://example.org/' }]);
  });
});
