// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { filterModels, isModelId, mayBeOpus48, tagWords, looksUncensored, MAX_LISTED_IMAGES, MAX_MODEL_ID_CHARS, MAX_MODEL_NAME_CHARS, MAX_MODELS, modelsFor, priceText, sanitizeModels, type ModelInfo } from './models';

/** One model as Venice's list gives it. */
function entry(id: string, spec: Record<string, unknown> = {}, type = 'text') {
  return { id, object: 'model', owned_by: 'venice.ai', type, model_spec: { name: id.toUpperCase(), privacy: 'private', offline: false, ...spec } };
}

function model(id: string, extra: Partial<ModelInfo> = {}): ModelInfo {
  return { id, name: id, kind: 'text', privacy: 'private', uncensored: false, tee: false, e2ee: false, webSearch: false, vision: false, functionCalling: false, maxImages: 1, price: null, ...extra };
}

describe('sanitizeModels', () => {
  it("keeps a model's name, privacy, tags, abilities and price range, cache prices included", () => {
    const raw = {
      data: [
        entry('deep-flash', {
          name: 'Deep Flash',
          privacy: 'anonymized',
          uncensored: true,
          capabilities: { supportsTeeAttestation: true, supportsE2EE: true, supportsWebSearch: true, supportsVision: true, supportsFunctionCalling: true, supportsMultipleImages: true, maxImages: 10 },
          pricing: { input: { usd: 0.15, diem: 0.15 }, output: { usd: 1.25 }, cache_input: { usd: 0.03 }, cache_write: { usd: 0.2 } },
          description: 'never kept',
        }),
      ],
    };
    expect(sanitizeModels(raw, 'text')).toEqual([
      { id: 'deep-flash', name: 'Deep Flash', kind: 'text', privacy: 'anonymized', uncensored: true, tee: true, e2ee: true, webSearch: true, vision: true, functionCalling: true, maxImages: 10, price: { min: 0.03, max: 1.25 } },
    ]);
  });

  it('gives a plain model no tags, and no price when the provider sent none or sent something else', () => {
    const [plain, odd] = sanitizeModels({ data: [entry('plain'), entry('odd', { privacy: 'public', uncensored: 'yes', capabilities: 'all', pricing: { input: { usd: '1' }, output: { usd: -1 }, cache_input: { usd: Number.NaN } } })] }, 'text');
    expect(plain).toEqual({ id: 'plain', name: 'PLAIN', kind: 'text', privacy: 'private', uncensored: false, tee: false, e2ee: false, webSearch: false, vision: false, functionCalling: false, maxImages: 1, price: null });
    expect(odd).toMatchObject({ privacy: null, uncensored: false, tee: false, webSearch: false, price: null });
  });

  it('reads how many pictures a model takes in one message: 1 unless the provider says it takes more', () => {
    const raw = {
      data: [
        entry('many', { capabilities: { supportsVision: true, supportsMultipleImages: true, maxImages: 20 } }),
        entry('one', { capabilities: { supportsVision: true, supportsMultipleImages: false } }),
        entry('unsaid', { capabilities: { supportsVision: true, supportsMultipleImages: true } }),
        entry('odd', { capabilities: { supportsVision: true, supportsMultipleImages: true, maxImages: 2.5 } }),
        entry('zero', { capabilities: { supportsVision: true, supportsMultipleImages: true, maxImages: 0 } }),
        entry('huge', { capabilities: { supportsVision: true, supportsMultipleImages: true, maxImages: 1e9 } }),
        entry('contradicts', { capabilities: { supportsVision: true, supportsMultipleImages: false, maxImages: 10 } }),
      ],
    };
    expect(sanitizeModels(raw, 'text').map((m) => [m.id, m.maxImages])).toEqual([
      ['many', 20],
      ['one', 1],
      ['unsaid', 1],
      ['odd', 1],
      ['zero', 1],
      ['huge', MAX_LISTED_IMAGES],
      ['contradicts', 1],
    ]);
  });

  it('leaves out offline models, models of another kind, and repeated names', () => {
    const raw = { data: [entry('on'), entry('off', { offline: true }), entry('picture', {}, 'image'), entry('on', { name: 'again' }), { id: 'untyped', model_spec: {} }] };
    expect(sanitizeModels(raw, 'text').map((m) => m.id)).toEqual(['on', 'untyped']);
    expect(sanitizeModels(raw, 'image').map((m) => m.id)).toEqual(['picture', 'untyped']);
  });

  it('gives an image model no token price', () => {
    const [picture] = sanitizeModels({ data: [entry('picture', { pricing: { input: { usd: 1 } } }, 'image')] }, 'image');
    expect(picture).toMatchObject({ kind: 'image', price: null });
  });

  it('drops an entry whose name could not be a model name in a call', () => {
    const raw = { data: [null, 'text', 7, {}, { id: 5 }, entry(''), entry('has space'), entry('שם'), entry('line\nbreak'), entry('x'.repeat(MAX_MODEL_ID_CHARS + 1)), entry('x'.repeat(MAX_MODEL_ID_CHARS)), entry('ok:v=1.5/b_c')] };
    expect(sanitizeModels(raw, 'text').map((m) => m.id)).toEqual(['x'.repeat(MAX_MODEL_ID_CHARS), 'ok:v=1.5/b_c']);
  });

  it("shows a name without control or direction characters, cut short, and falls back to the call name", () => {
    const raw = {
      data: [
        entry('a', { name: ' Nice\u0000 ‮eman⁦‏؜\u0085 ' }),
        entry('b', { name: 'n'.repeat(MAX_MODEL_NAME_CHARS * 10) }),
        entry('c', { name: 42 }),
        entry('d', { name: '‮\u0007' }),
        { id: 'e' },
      ],
    };
    const [a, b, c, d, e] = sanitizeModels(raw, 'text');
    expect(a.name).toBe('Nice eman');
    expect(b.name).toBe('n'.repeat(MAX_MODEL_NAME_CHARS));
    expect(c.name).toBe('c');
    expect(d.name).toBe('d');
    expect(e).toMatchObject({ id: 'e', name: 'e', privacy: null });
  });

  it('counts a model as uncensored when its name says so, even without the mark', () => {
    const [named, marked, neither] = sanitizeModels({ data: [entry('e2ee-deep-flash-Abliterated'), entry('quiet', { uncensored: true }), entry('quiet-2')] }, 'text');
    expect(named.uncensored).toBe(true);
    expect(marked.uncensored).toBe(true);
    expect(neither.uncensored).toBe(false);
  });

  it('gives an empty list for an answer that is not a list of models, and keeps no more than the most it holds', () => {
    for (const raw of [null, undefined, 'models', 5, [], {}, { data: 'x' }, { data: {} }]) expect(sanitizeModels(raw, 'text')).toEqual([]);
    const many = { data: Array.from({ length: MAX_MODELS + 5 }, (_, n) => entry(`m-${n}`)) };
    expect(sanitizeModels(many, 'text')).toHaveLength(MAX_MODELS);
  });
});

describe('isModelId', () => {
  it("takes only what a model's call name looks like", () => {
    expect(isModelId('deepseek-4-1')).toBe(true);
    expect(isModelId('x'.repeat(MAX_MODEL_ID_CHARS))).toBe(true);
    for (const bad of ['', 'two words', 'שם', 'line\nbreak', 'x'.repeat(MAX_MODEL_ID_CHARS + 1), 7, null, undefined]) expect(isModelId(bad)).toBe(false);
  });
});

describe('looksUncensored', () => {
  it('reads it from the name, in any letter case', () => {
    expect(looksUncensored('venice-uncensored')).toBe(true);
    expect(looksUncensored('deepseek-v4-1-flash-1017-UNCENSORED')).toBe(true);
    expect(looksUncensored('e2ee-deepseek-abliterated')).toBe(true);
    expect(looksUncensored('llama-3.3-70b')).toBe(false);
    expect(looksUncensored('')).toBe(false);
  });
});

describe('modelsFor', () => {
  const all = [
    model('plain'),
    model('searcher', { webSearch: true }),
    model('reader', { vision: true }),
    model('wild', { uncensored: true, webSearch: true, vision: true }),
    model('painter', { kind: 'image' }),
    model('wild-painter', { kind: 'image', uncensored: true }),
  ];
  const ids = (list: ModelInfo[]) => list.map((m) => m.id);

  it('offers text models for chat and maths, and image models for drawing', () => {
    expect(ids(modelsFor('chat', all, false))).toEqual(['plain', 'searcher', 'reader']);
    expect(ids(modelsFor('math', all, false))).toEqual(['plain', 'searcher', 'reader']);
    expect(ids(modelsFor('draw', all, false))).toEqual(['painter']);
  });

  it('offers the tools mode only text models that can call tools, and an uncensored one only in a parent\'s own use', () => {
    const withTools = [...all, model('caller', { functionCalling: true }), model('wild-caller', { functionCalling: true, uncensored: true }), model('painter-caller', { kind: 'image', functionCalling: true })];
    expect(ids(modelsFor('tools', withTools, false))).toEqual(['caller']);
    expect(ids(modelsFor('tools', withTools, true))).toEqual(['caller', 'wild-caller']);
  });

  it('offers search mode only models that search the web, and attached files only models that read pictures', () => {
    expect(ids(modelsFor('search', all, false))).toEqual(['searcher']);
    expect(ids(modelsFor('files', all, false))).toEqual(['reader']);
  });

  it("offers uncensored models only in a parent's own use", () => {
    expect(ids(modelsFor('chat', all, true))).toEqual(['plain', 'searcher', 'reader', 'wild']);
    expect(ids(modelsFor('search', all, true))).toEqual(['searcher', 'wild']);
    expect(ids(modelsFor('files', all, true))).toEqual(['reader', 'wild']);
    expect(ids(modelsFor('draw', all, true))).toEqual(['painter', 'wild-painter']);
  });
});

describe('filterModels', () => {
  const all = [model('deepseek-v4-1-flash', { name: 'DeepSeek V4.1 Flash' }), model('llama-3.3-70b', { name: 'Llama 3.3 70B' }), model('qwen3-vl', { name: 'Qwen 3 VL' })];
  const ids = (typed: string) => filterModels(all, typed).map((m) => m.id);

  it('keeps everything while nothing is typed', () => {
    expect(ids('')).toHaveLength(3);
    expect(ids('   ')).toHaveLength(3);
  });

  it('finds by part of the shown name or of the call name, in any letter case', () => {
    expect(ids('deep')).toEqual(['deepseek-v4-1-flash']);
    expect(ids('LLAMA')).toEqual(['llama-3.3-70b']);
    expect(ids('v4-1')).toEqual(['deepseek-v4-1-flash']);
    expect(ids('70B')).toEqual(['llama-3.3-70b']);
  });

  it('needs every typed word, in any order', () => {
    expect(ids('flash deep')).toEqual(['deepseek-v4-1-flash']);
    expect(ids('deep llama')).toEqual([]);
    expect(ids('nothing-like-it')).toEqual([]);
  });

  it('finds by a whole tag too, in any letter case, together with a name', () => {
    const tagged = [
      model('glm-flash', { privacy: 'private', e2ee: true, tee: true }),
      model('venice-uncensored', { privacy: 'anonymized', uncensored: true }),
      model('plain-model', { privacy: null }),
    ];
    const found = (typed: string) => filterModels(tagged, typed).map((m) => m.id);
    expect(found('E2EE')).toEqual(['glm-flash']);
    expect(found('tee')).toEqual(['glm-flash']);
    expect(found('private')).toEqual(['glm-flash']);
    expect(found('anonymized')).toEqual(['venice-uncensored']);
    expect(found('uncensored')).toEqual(['venice-uncensored']);
    expect(found('e2ee glm')).toEqual(['glm-flash']);
    expect(found('e2ee plain')).toEqual([]);
    const withZdr = [...tagged, model('ppq-zdr', { privacy: 'zdr' })];
    expect(filterModels(withZdr, 'ZDR').map((m) => m.id)).toEqual(['ppq-zdr']);
    expect(filterModels(withZdr, 'private').map((m) => m.id)).toEqual(['glm-flash']);
    // A tag counts only whole: part of one finds nothing that its name doesn't hold.
    expect(found('e2e')).toEqual([]);
    expect(found('priv')).toEqual([]);
  });
});

describe('mayBeOpus48', () => {
  it('catches Opus 4.8 under any name, an Opus with no version and an alias, and nothing else', () => {
    for (const name of ['anthropic/claude-opus-4.8', 'claude-opus-4-8', 'Anthropic/Claude-Opus-4.8', 'opus-4.8', 'claude-4.8-opus-20260101', 'anthropic/claude-opus-4.8:online', '~anthropic/claude-opus-latest', 'anthropic/claude-opus', 'claude-opus-4', 'claude-opus-48', 'opus48', 'anthropic/claude-opus-48:online', 'claude-opus-408', 'claude-opus-20261201', 'claude-opus-4_8', 'claude-opus.4.8', 'claude-opus-04.8', 'claude-opus-2026-12-01', 'anthropic/claude-opus-2026-12-01', 'claude-opus-4-20261201', 'claude-opus-4-2026-12-01', 'claude-opus-4.80', 'claude-opus-4.08', 'us.anthropic.claude-opus-4-8-v1:0', 'claude-opus-4-8@20261001', 'claude-opus-4-8-20261201']) {
      expect(mayBeOpus48(name)).toBe(true);
    }
    for (const name of ['anthropic/claude-opus-4.81', 'claude-opus-4.5', 'claude-opus-4-5-20251101', 'anthropic/claude-sonnet-4.8', 'claude-opus-14.8', 'meta-llama/llama-3.3-70b', 'anthropic/claude-opus-5', 'claude-3-opus', 'claude-3-opus-20240229', 'claude-opus5', 'claude-opus_5', 'claude-5-opus', 'claude-opus-5-5', 'claude-opus-1.4.8', 'claude-opus-4-7', 'claude-opus-4-6', 'claude-opus-5-5-20260921', 'claude-opus-4-5-20251101', 'claude-3-opus-20240229']) {
      expect(mayBeOpus48(name)).toBe(false);
    }
  });
});

describe('tagWords', () => {
  it('names the tags a model shows, and nothing for a model without any', () => {
    expect(tagWords(model('a', { privacy: 'private', uncensored: true, tee: true, e2ee: true }))).toEqual(['private', 'uncensored', 'tee', 'e2ee']);
    expect(tagWords(model('b', { privacy: null }))).toEqual([]);
    expect(tagWords(model('z', { privacy: 'zdr' }))).toEqual(['zdr']);
  });
});

describe('priceText', () => {
  it('shows the range in USD for a million tokens, two digits after the dot', () => {
    expect(priceText({ min: 0.03, max: 1.25 })).toBe('USD 0.03-1.25 / 1M');
    expect(priceText({ min: 0.5, max: 12 })).toBe('USD 0.50-12.00 / 1M');
    expect(priceText({ min: 0, max: 2 })).toBe('USD 0.00-2.00 / 1M');
  });

  it('shows one price when the cheapest and the dearest are the same', () => {
    expect(priceText({ min: 0.6, max: 0.6 })).toBe('USD 0.60 / 1M');
  });

  it('keeps a price under a cent readable instead of rounding it to nothing', () => {
    expect(priceText({ min: 0.0045, max: 0.005 })).toBe('USD 0.0045-0.005 / 1M');
    expect(priceText({ min: 1e-12, max: 1 })).toBe('USD 0.00-1.00 / 1M');
  });
});
