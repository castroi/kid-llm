// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { AI_PROVIDERS, allEndpoints, canDraw } from './catalog';
import { sanitizePpqModels } from './models';
import { AiError, SAFE_FETCH, type FetchLike } from './providers';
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
  it('calls only its chat and models endpoints, and they are in the CSP list', () => {
    expect(Object.values(AI_PROVIDERS.payperq.endpoints).sort()).toEqual(['https://api.ppq.ai/v1/chat/completions', 'https://api.ppq.ai/v1/models']);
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

  it('checks that PayPerQ can be reached, and says the key itself is checked by the first message', async () => {
    const { fetch, calls } = fetchOnce(200, JSON.stringify(LIST));
    const note = await checkConnection('payperq', KEY, { fetch });
    expect(note).toContain('PayPerQ');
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
