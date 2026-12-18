// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { ModeId } from '../core/modes';
import { callFor, DEFAULT_SETTINGS, fileModelFor, modelFor, type Settings } from '../storage/settings';
import type { AiProviderId } from '../../packages/llm-providers/src/catalog';
import { ADAPTERS, AiError, checkEnclave, type ChatCall, type FetchLike } from '../../packages/llm-providers/src/providers';

/** Routers pick another model per call; none may ever be sent. */
const ROUTERS = ['auto', 'AUTO', 'auto:nitro', 'openrouter/auto', '~openrouter/auto', '~~auto', 'autoclaw', 'autoclaw/fast', 'autorouter/x', 'ppq/free', 'openrouter/free:', 'OpenRouter/Free'];
/** Not a model's call name: empty, spaces, a hidden or non-ASCII character, too long. */
const NOT_NAMES = ['', ' ', 'gpt 4', 'gpt\u200b-4', 'au\u200bto', 'model\n', 'מודל', 'a'.repeat(201)];
const NAMES = ['openai/gpt-test', 'llama-3.3-70b', 'venice-uncensored', 'anthropic/claude-sonnet-4.5', '~anthropic/claude-opus-latest', 'x/automatic', 'perplexity/sonar'];

/** Records every request and answers each with a server error, so a call that got past the checks fails afterwards. */
function recording(): { fetch: FetchLike; urls: string[] } {
  const urls: string[] = [];
  return {
    urls,
    fetch: (url) => {
      urls.push(url);
      return Promise.resolve(new Response('no', { status: 500 }));
    },
  };
}

function chat(model: string, fetch: FetchLike, extra: Partial<ChatCall> = {}): ChatCall {
  return { model, systemPrompt: '', messages: [{ role: 'user', content: 'שלום' }], apiKey: 'sk-test', signal: new AbortController().signal, fetch, webSearch: false, e2ee: false, onDelta: () => undefined, onAlive: () => undefined, ...extra };
}

async function refusal(promise: Promise<unknown>): Promise<AiError> {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(AiError);
  return err as AiError;
}

const PROVIDERS: AiProviderId[] = ['venice', 'payperq'];
const MODES: ModeId[] = ['chat', 'search', 'math', 'draw', 'tools'];

describe('a provider call refuses a model the app never calls, and sends nothing', () => {
  it.each(PROVIDERS)('%s chat: routers and names that are not model names', async (provider) => {
    for (const model of [...ROUTERS, ...NOT_NAMES]) {
      const { fetch, urls } = recording();
      expect((await refusal(ADAPTERS[provider].streamChat(chat(model, fetch)))).reason, model).toBe('bad-request');
      expect(urls, model).toEqual([]);
    }
  });

  it('Venice chat with end-to-end encryption, its enclave check, and its pictures', async () => {
    for (const model of [...ROUTERS, ...NOT_NAMES]) {
      const e2ee = recording();
      expect((await refusal(ADAPTERS.venice.streamChat(chat(model, e2ee.fetch, { e2ee: true })))).reason, model).toBe('bad-request');
      expect(e2ee.urls, model).toEqual([]);

      const check = recording();
      const report = await checkEnclave({ model, apiKey: 'sk-test', signal: new AbortController().signal, fetch: check.fetch });
      expect(report.failed?.reason, model).toBe('bad-request');
      expect(report.passed, model).toEqual([]);
      expect(check.urls, model).toEqual([]);

      const picture = recording();
      expect((await refusal(ADAPTERS.venice.generateImage({ model, prompt: 'חתול', safetyLine: 'safe', apiKey: 'sk-test', signal: new AbortController().signal, fetch: picture.fetch }))).reason, model).toBe('bad-request');
      expect(picture.urls, model).toEqual([]);
    }
  });

  it.each(PROVIDERS)('%s: every model the settings or a parent’s pick let through is still called, so no mode that works stops working', async (provider) => {
    const allowed = allowedBySettings(provider);
    expect(allowed).toEqual(expect.arrayContaining(NAMES));
    for (const model of allowed) {
      for (const webSearch of [false, true]) {
        const { fetch, urls } = recording();
        await ADAPTERS[provider].streamChat(chat(model, fetch, { webSearch })).catch(() => undefined);
        expect(urls.length, `${model}, search ${webSearch}`).toBeGreaterThan(0);
      }
      if (provider !== 'venice') continue;
      const e2ee = recording();
      await ADAPTERS.venice.streamChat(chat(model, e2ee.fetch, { e2ee: true })).catch(() => undefined);
      expect(e2ee.urls.length, `${model}, E2EE`).toBeGreaterThan(0);
      const check = recording();
      const report = await checkEnclave({ model, apiKey: 'sk-test', signal: new AbortController().signal, fetch: check.fetch });
      expect(report.failed?.reason, `${model}, enclave check`).not.toBe('bad-request');
      expect(check.urls.length, `${model}, enclave check`).toBeGreaterThan(0);
      const picture = recording();
      await ADAPTERS.venice.generateImage({ model, prompt: 'חתול', safetyLine: 'safe', apiKey: 'sk-test', signal: new AbortController().signal, fetch: picture.fetch }).catch(() => undefined);
      expect(picture.urls.length, `${model}, picture`).toBeGreaterThan(0);
    }
  });
});

/**
 * Every name, among those used here, that some way of choosing a model hands to a call: each
 * mode's model and the model for files, in her use and in a parent's own, and a parent's picks
 * for text (search off and on), drawing and tools.
 */
function allowedBySettings(provider: AiProviderId): string[] {
  const found = new Set<string>();
  const add = (model: string) => {
    if (model !== '') found.add(model);
  };
  for (const model of [...NAMES, ...ROUTERS, ...NOT_NAMES]) {
    for (const parentUse of [false, true]) {
      const settings: Settings = { ...DEFAULT_SETTINGS, provider, ...(parentUse ? { parentUse } : {}), fileModel: model, models: { chat: model, search: model, math: model, draw: model, tools: model } };
      for (const mode of MODES) add(modelFor(mode, settings));
      add(fileModelFor(settings));
    }
    const parent: Settings = { ...DEFAULT_SETTINGS, provider, parentUse: true };
    for (const search of ['off', 'on'] as const) add(callFor('chat', parent, { parentUse: true, pick: { provider, model, search } }).model);
    add(callFor('draw', parent, { parentUse: true, drawPick: { provider, model } }).model);
    add(callFor('tools', parent, { parentUse: true, toolsPick: { provider, model, functionCalling: true } }).model);
  }
  return [...found];
}
