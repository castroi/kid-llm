import { describe, expect, it } from 'vitest';
import {
  apiKeyEntry,
  DEFAULT_SETTINGS,
  loadApiKey,
  loadSettings,
  MAX_DAILY_LIMIT,
  MAX_MODEL_CHARS,
  MAX_NAME_CHARS,
  MAX_SYSTEM_PROMPT_CHARS,
  fileModelFor,
  isE2ee,
  isZdr,
  isUncensored,
  missingFor,
  modelFor,
  pictureLimitFor,
  sanitizeSettings,
  saveApiKey,
  saveSettings,
  SETTINGS_KEY,
  canCallTools,
  toolsFor,
  callFor,
  missingForCall,
  enabledTools,
  isKidServer,
  type Settings,
} from './settings';
import type { ParentPick, ToolsPick } from '../core/chat';

describe("callFor: a parent's pick of model", () => {
  const settings: Settings = {
    ...DEFAULT_SETTINGS,
    provider: 'venice',
    models: { chat: 'chat-model', search: 'search-model', math: 'math-model', draw: 'draw-model', tools: 'tools-model' },
    fileModel: 'files-model',
    fileModelImages: 3,
    e2ee: ['chat-model'],
  };
  const parents = { ...settings, parentUse: true as const };
  const pick: ParentPick = { provider: 'payperq', model: 'private/deepseek', search: 'on', vision: true, maxImages: 8 };
  const parentChat = { parentUse: true as const, pick };

  it("is used only in a parent's own use, on a parent's own chat, in a text mode", () => {
    for (const mode of ['chat', 'search', 'math'] as const) {
      expect(callFor(mode, parents, parentChat)).toMatchObject({ provider: 'payperq', model: 'private/deepseek', picked: true });
    }
    // Her use: the stored pick is never read, whatever the chat says.
    expect(callFor('chat', settings, parentChat)).toEqual({ provider: 'venice', model: 'chat-model', fileModel: 'files-model', pictureLimit: 3, search: 'off', e2ee: true, zdr: false, picked: false, tools: [] });
    // One of her chats, opened in a parent's own use.
    expect(callFor('chat', parents, { pick })).toMatchObject({ provider: 'venice', model: 'chat-model', picked: false });
    expect(callFor('chat', parents, { parentUse: undefined, pick })).toMatchObject({ picked: false });
    // Drawing has a pick of its own: without one, the parent area's model and provider.
    expect(callFor('draw', parents, parentChat)).toMatchObject({ provider: 'venice', model: 'draw-model', picked: false });
    // So has the tools mode: the text pick never answers it.
    expect(callFor('tools', parents, parentChat)).toMatchObject({ provider: 'venice', model: 'tools-model', picked: false });
    // No pick: as before.
    expect(callFor('search', parents, { parentUse: true })).toEqual({ provider: 'venice', model: 'search-model', fileModel: 'files-model', pictureLimit: 3, search: 'on', e2ee: false, zdr: false, picked: false, tools: [] });
  });

  it('caps pictures at 5, sends files to the picked model only when it reads pictures, and keeps E2EE to Venice', () => {
    expect(callFor('chat', parents, parentChat)).toMatchObject({ fileModel: 'private/deepseek', pictureLimit: 5 });
    expect(callFor('chat', parents, { parentUse: true, pick: { ...pick, vision: undefined, maxImages: undefined } })).toMatchObject({ fileModel: '', pictureLimit: 1 });
    expect(callFor('chat', parents, { parentUse: true, pick: { provider: 'venice', model: 'glm', search: 'off', e2ee: true } }).e2ee).toBe(true);
    expect(callFor('chat', parents, { parentUse: true, pick: { provider: 'payperq', model: 'glm', search: 'off', e2ee: true } }).e2ee).toBe(false);
  });

  it('asks for zero data retention for a picked PayPerQ model tagged zdr, and for a tagged model of the parent area', () => {
    expect(callFor('chat', parents, { parentUse: true, pick: { provider: 'payperq', model: 'glm', search: 'off', zdr: true } }).zdr).toBe(true);
    expect(callFor('chat', parents, { parentUse: true, pick: { provider: 'payperq', model: 'glm', search: 'off' } }).zdr).toBe(false);
    expect(callFor('chat', parents, { parentUse: true, pick: { provider: 'venice', model: 'glm', search: 'off', zdr: true } }).zdr).toBe(false);
    // A pick that can't be used (a router) has no model, so nothing to ask for.
    expect(callFor('chat', parents, { parentUse: true, pick: { provider: 'payperq', model: 'openrouter/auto', search: 'off', zdr: true } }).zdr).toBe(false);
    // No pick: the tag saved with the parent area's choice.
    expect(callFor('chat', { ...parents, provider: 'payperq', zdr: ['chat-model'] }, { parentUse: true }).zdr).toBe(true);
  });

  it('counts a picked ZDR model that may be Claude Opus 4.8 as not set up while it searches', () => {
    const opus = (search: ParentPick['search'], model = 'anthropic/claude-opus-4.8') => callFor('chat', parents, { parentUse: true, pick: { provider: 'payperq', model, search, zdr: true } });
    expect(opus('on').model).toBe('');
    expect(opus('off')).toMatchObject({ model: 'anthropic/claude-opus-4.8', zdr: true });
    expect(opus('on', 'anthropic/claude-opus-4.5').model).toBe('anthropic/claude-opus-4.5');
    expect(callFor('search', parents, { parentUse: true, pick: { provider: 'payperq', model: 'anthropic/claude-opus-4.8', search: 'off', zdr: true } }).model).toBe('');
  });

  it('searches as the pick says, as far as its provider can; the search mode always searches', () => {
    const withSearch = (search: ParentPick['search'], provider: ParentPick['provider'] = 'venice') => callFor('chat', parents, { parentUse: true, pick: { provider, model: 'glm', search } }).search;
    expect(withSearch('off')).toBe('off');
    expect(withSearch('on')).toBe('on');
    expect(withSearch('auto')).toBe('auto');
    expect(withSearch('auto', 'payperq')).toBe('off');
    expect(callFor('search', parents, { parentUse: true, pick: { provider: 'venice', model: 'glm', search: 'off' } }).search).toBe('on');
  });

  it('never calls a router, nor a model that always searches while search is off', () => {
    expect(callFor('chat', parents, { parentUse: true, pick: { provider: 'payperq', model: 'openrouter/auto', search: 'on' } }).model).toBe('');
    for (const router of ['autoclaw/coding', 'autorouter/fast', 'ppq/free', 'openrouter/free:beta', '~openrouter/auto', 'openrouter/free:', 'has space']) {
      expect(callFor('chat', parents, { parentUse: true, pick: { provider: 'payperq', model: router, search: 'off' } }).model).toBe('');
    }
    expect(callFor('chat', parents, { parentUse: true, pick: { provider: 'payperq', model: 'perplexity/sonar', search: 'off' } })).toMatchObject({ model: '', fileModel: '' });
    expect(callFor('chat', parents, { parentUse: true, pick: { provider: 'payperq', model: 'perplexity/sonar', search: 'on' } }).model).toBe('perplexity/sonar');
    // An uncensored model may answer: only a parent's own use gets here.
    expect(callFor('chat', parents, { parentUse: true, pick: { provider: 'venice', model: 'venice-uncensored', search: 'off', uncensored: true } }).model).toBe('venice-uncensored');
  });

  it("says what is missing for the pick's own provider", () => {
    const call = callFor('chat', parents, parentChat);
    expect(missingForCall('chat', call, '')).toBe('key');
    expect(missingForCall('chat', call, 'sk-ppq')).toBeNull();
    expect(missingForCall('chat', callFor('chat', parents, { parentUse: true, pick: { provider: 'payperq', model: 'auto', search: 'off' } }), 'sk-ppq')).toBe('model');
    // Without a pick, as before.
    expect(missingForCall('search', callFor('search', settings, {}), 'sk')).toBe(missingFor('search', settings, 'sk'));
  });

  const geocode = { name: 'geocode', description: 'Finds a place', parameters: { type: 'object', properties: { q: { type: 'string' } } } };
  const withTools: Settings = { ...parents, toolServers: [{ url: 'https://transit.foondy.uk/mcp', token: 'tok', tools: [geocode], on: ['geocode'] }] };

  it("answers the tools mode with the tools pick: no search, no files, no E2EE, the parent area's tools", () => {
    const toolsPick: ToolsPick = { provider: 'venice', model: 'glm', functionCalling: true };
    const call = callFor('tools', withTools, { parentUse: true, toolsPick, pick });
    expect(call).toEqual({ provider: 'venice', model: 'glm', search: 'off', fileModel: '', pictureLimit: 1, e2ee: false, zdr: false, picked: true, tools: [{ server: 'https://transit.foondy.uk/mcp', token: 'tok', spec: geocode }] });
    expect(missingForCall('tools', call, 'sk')).toBeNull();
    // Her use, or one of her chats: the parent area's model.
    expect(callFor('tools', { ...withTools, parentUse: undefined }, { parentUse: true, toolsPick })).toMatchObject({ model: 'tools-model', picked: false });
    expect(callFor('tools', withTools, { toolsPick })).toMatchObject({ model: 'tools-model', picked: false });
    // The tools pick answers only the tools mode.
    expect(callFor('chat', withTools, { parentUse: true, toolsPick })).toMatchObject({ model: 'chat-model', picked: false, tools: [] });
    // No tool turned on: not set up.
    const none = callFor('tools', { ...withTools, toolServers: [{ ...withTools.toolServers![0], on: [] }] }, { parentUse: true, toolsPick });
    expect(missingForCall('tools', none, 'sk')).toBe('model');
    // A model that always searches is never called with tools, whatever a stored chat says; nor is a router.
    expect(callFor('tools', withTools, { parentUse: true, toolsPick: { provider: 'payperq', model: 'perplexity/sonar', functionCalling: true } }).model).toBe('');
    expect(callFor('tools', withTools, { parentUse: true, toolsPick: { provider: 'payperq', model: 'openrouter/auto', functionCalling: true } }).model).toBe('');
    // ZDR stays PayPerQ's.
    expect(callFor('tools', withTools, { parentUse: true, toolsPick: { provider: 'payperq', model: 'glm', functionCalling: true, zdr: true } }).zdr).toBe(true);
    expect(callFor('tools', withTools, { parentUse: true, toolsPick: { provider: 'venice', model: 'glm', functionCalling: true, zdr: true } }).zdr).toBe(false);
    // Picked for tools, whether or not the parent area set a tools model.
    const noToolsModel = { ...withTools, models: { ...withTools.models, tools: '' } };
    expect(missingForCall('tools', callFor('tools', noToolsModel, { parentUse: true, toolsPick }), 'sk')).toBeNull();
  });

  it("answers drawing with the drawing pick, only in a parent's own use and only from a provider that can draw", () => {
    const drawPick = { provider: 'venice' as const, model: 'flux-dev' };
    expect(callFor('draw', parents, { parentUse: true, drawPick })).toEqual({ provider: 'venice', model: 'flux-dev', fileModel: '', pictureLimit: 1, search: 'off', e2ee: false, zdr: false, picked: true, tools: [] });
    // Her use, or one of her chats: the parent area's model.
    expect(callFor('draw', settings, { parentUse: true, drawPick })).toMatchObject({ model: 'draw-model', picked: false });
    expect(callFor('draw', parents, { drawPick })).toMatchObject({ model: 'draw-model', picked: false });
    // The drawing pick answers only drawing; the text pick never draws.
    expect(callFor('chat', parents, { parentUse: true, drawPick })).toMatchObject({ model: 'chat-model', picked: false });
    expect(callFor('draw', parents, { parentUse: true, pick })).toMatchObject({ model: 'draw-model', picked: false });
    // A provider whose pictures can't be checked never draws, whatever a stored chat says; nor does a router.
    expect(callFor('draw', parents, { parentUse: true, drawPick: { provider: 'payperq', model: 'flux-dev' } }).model).toBe('');
    expect(callFor('draw', parents, { parentUse: true, drawPick: { provider: 'venice', model: 'auto' } }).model).toBe('');
    // Picked for drawing, whether or not the parent area set a drawing model.
    const noDrawModel = { ...parents, models: { ...parents.models, draw: '' } };
    expect(missingForCall('draw', callFor('draw', noDrawModel, { parentUse: true, drawPick }), 'sk')).toBeNull();
  });
});

/** A phone's storage, in memory. */
function memory(initial: Record<string, string> = {}) {
  const entries = new Map(Object.entries(initial));
  return {
    entries,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => void entries.set(key, value),
    removeItem: (key: string) => void entries.delete(key),
  };
}

/** A browser with storage switched off or full. */
const refusing = {
  getItem: () => {
    throw new Error('denied');
  },
  setItem: () => {
    throw new Error('full');
  },
  removeItem: () => {
    throw new Error('denied');
  },
};

const SET_UP: Settings = {
  provider: 'venice',
  models: { chat: 'model-a', search: 'model-b', math: 'model-c', draw: 'model-d', tools: '' },
  systemPrompt: 'Be kind.',
  childName: 'נועה',
  dailyLimit: 50,
};

describe('settings', () => {
  it('start as defaults: nothing set up, no limit', () => {
    expect(loadSettings(memory())).toEqual(DEFAULT_SETTINGS);
  });

  it('come back as they were saved', () => {
    const storage = memory();
    expect(saveSettings(SET_UP, storage)).toBe(true);
    expect(loadSettings(storage)).toEqual(SET_UP);
  });

  it('never hand out the shared defaults object, so a change in one place cannot leak', () => {
    const loaded = loadSettings(memory());
    loaded.models.chat = 'changed';
    expect(DEFAULT_SETTINGS.models.chat).toBe('');
    expect(loadSettings(refusing).models.chat).toBe('');
  });

  it('fall back to defaults when what is stored cannot be read', () => {
    expect(loadSettings(memory({ [SETTINGS_KEY]: '{not json' }))).toEqual(DEFAULT_SETTINGS);
    expect(loadSettings(refusing)).toEqual(DEFAULT_SETTINGS);
  });

  it('say so when the browser refuses to save', () => {
    expect(saveSettings(SET_UP, refusing)).toBe(false);
  });

  it('drop unknown fields and wrong types, and cut texts that are too long', () => {
    const clean = sanitizeSettings({
      provider: 'somewhere-else',
      models: { chat: '  model-a  ', search: 7, extra: 'x' },
      systemPrompt: 'x'.repeat(MAX_SYSTEM_PROMPT_CHARS + 50),
      childName: 42,
      dailyLimit: '10',
      apiKey: 'sk-should-not-be-here',
    });
    expect(clean.provider).toBe('venice');
    expect(clean.models).toEqual({ chat: 'model-a', search: '', math: '', draw: '', tools: '' });
    expect(clean.systemPrompt).toHaveLength(MAX_SYSTEM_PROMPT_CHARS);
    expect(clean.childName).toBe('');
    expect(clean.dailyLimit).toBeNull();
    expect(clean).not.toHaveProperty('apiKey');
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings('text')).toEqual(DEFAULT_SETTINGS);
  });

  it('accept only a provider the app knows, not a name every object happens to have', () => {
    for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty', '']) {
      expect(sanitizeSettings({ provider: name }).provider).toBe('venice');
    }
    expect(sanitizeSettings(JSON.parse('{"__proto__": {"provider": "x"}, "models": {"__proto__": {"chat": "m"}}}'))).toEqual(DEFAULT_SETTINGS);
  });

  it('never fail, whatever was stored or imported', () => {
    for (const junk of [[], [1, 2], 7, true, { models: [] }, { models: 'x' }, { models: { chat: { deep: 1 } } }, { systemPrompt: {} }, { dailyLimit: {} }, { dailyLimit: NaN }]) {
      expect(sanitizeSettings(junk)).toEqual(DEFAULT_SETTINGS);
    }
  });

  it('cut a name and a model name that are too long, without breaking an emoji in half', () => {
    const clean = sanitizeSettings({ childName: 'נ'.repeat(MAX_NAME_CHARS + 10), models: { chat: 'm'.repeat(MAX_MODEL_CHARS + 10) } });
    expect(clean.childName).toHaveLength(MAX_NAME_CHARS);
    expect(clean.models.chat).toHaveLength(MAX_MODEL_CHARS);
    expect(sanitizeSettings({ childName: `${'נ'.repeat(MAX_NAME_CHARS - 1)}😀` }).childName).toBe('נ'.repeat(MAX_NAME_CHARS - 1));
  });

  it('are stored without anything that is not a setting, such as a key pasted into the wrong place', () => {
    const storage = memory();
    saveSettings({ ...SET_UP, apiKey: 'sk-secret' } as Settings, storage);
    expect(storage.entries.get(SETTINGS_KEY)).not.toContain('sk-secret');
  });

  it("are a child's unless a parent's own use was saved as exactly `true`", () => {
    expect(DEFAULT_SETTINGS).not.toHaveProperty('parentUse');
    expect(sanitizeSettings({ parentUse: true }).parentUse).toBe(true);
    for (const junk of [false, 'true', 1, 'yes', {}, [], null, undefined]) {
      expect(sanitizeSettings({ parentUse: junk })).not.toHaveProperty('parentUse');
    }
    // What can't be read at all is a child's phone too.
    expect(loadSettings(memory({ [SETTINGS_KEY]: '{not json' }))).not.toHaveProperty('parentUse');
    expect(loadSettings(memory())).not.toHaveProperty('parentUse');
  });

  it("keep a parent's own use across a save, and forget it when it is switched back", () => {
    const storage = memory();
    saveSettings({ ...SET_UP, parentUse: true }, storage);
    expect(loadSettings(storage).parentUse).toBe(true);
    saveSettings({ ...SET_UP, parentUse: undefined }, storage);
    expect(loadSettings(storage)).not.toHaveProperty('parentUse');
    expect(storage.entries.get(SETTINGS_KEY)).not.toContain('parentUse');
  });

  it("keep what was written for a parent in its own field, apart from what was written for her", () => {
    const storage = memory();
    saveSettings({ ...SET_UP, parentSystemPrompt: 'Be brief.' }, storage);
    expect(loadSettings(storage)).toEqual({ ...SET_UP, parentSystemPrompt: 'Be brief.' });
    // Settings saved before there were two texts: her text stays hers, and a parent has none.
    expect(sanitizeSettings({ systemPrompt: 'Be kind.' })).not.toHaveProperty('parentSystemPrompt');
    expect(sanitizeSettings({ systemPrompt: 'Be kind.' }).systemPrompt).toBe('Be kind.');
    expect(DEFAULT_SETTINGS).not.toHaveProperty('parentSystemPrompt');
    // Neither field is read for the other.
    expect(sanitizeSettings({ parentSystemPrompt: 'Be brief.' }).systemPrompt).toBe('');
    expect(sanitizeSettings({ systemPrompt: {}, parentSystemPrompt: 'Be brief.' })).toMatchObject({ systemPrompt: '', parentSystemPrompt: 'Be brief.' });
  });

  it("save nothing for a parent's text that is empty or not text, and cut one that is too long", () => {
    for (const junk of ['', '   ', '\n', 7, true, null, {}, [], ['Be brief.'], { text: 'Be brief.' }]) {
      expect(sanitizeSettings({ systemPrompt: 'Be kind.', parentSystemPrompt: junk })).not.toHaveProperty('parentSystemPrompt');
      expect(sanitizeSettings({ systemPrompt: 'Be kind.', parentSystemPrompt: junk }).systemPrompt).toBe('Be kind.');
    }
    const long = sanitizeSettings({ systemPrompt: 'k'.repeat(MAX_SYSTEM_PROMPT_CHARS + 50), parentSystemPrompt: 'a'.repeat(MAX_SYSTEM_PROMPT_CHARS + 50) });
    expect(long.systemPrompt).toBe('k'.repeat(MAX_SYSTEM_PROMPT_CHARS));
    expect(long.parentSystemPrompt).toBe('a'.repeat(MAX_SYSTEM_PROMPT_CHARS));
    // Removing a parent's text removes the field from the phone; her text is untouched.
    const storage = memory();
    saveSettings({ ...SET_UP, parentSystemPrompt: 'Be brief.' }, storage);
    saveSettings({ ...SET_UP, parentSystemPrompt: undefined }, storage);
    expect(storage.entries.get(SETTINGS_KEY)).not.toContain('parentSystemPrompt');
    expect(loadSettings(storage)).toEqual(SET_UP);
  });

  it('accept a daily limit only as a whole number of at least 1, capped', () => {
    expect(sanitizeSettings({ dailyLimit: 20 }).dailyLimit).toBe(20);
    expect(sanitizeSettings({ dailyLimit: 0 }).dailyLimit).toBeNull();
    expect(sanitizeSettings({ dailyLimit: -5 }).dailyLimit).toBeNull();
    expect(sanitizeSettings({ dailyLimit: 2.5 }).dailyLimit).toBeNull();
    expect(sanitizeSettings({ dailyLimit: 1e9 }).dailyLimit).toBe(MAX_DAILY_LIMIT);
  });
});

describe('the API key', () => {
  it('is kept in its own entry, apart from the settings', () => {
    const storage = memory();
    saveSettings(SET_UP, storage);
    expect(saveApiKey('venice', '  sk-secret\n', storage)).toBe(true);
    expect(loadApiKey('venice', storage)).toBe('sk-secret');
    expect(storage.entries.get(apiKeyEntry('venice'))).toBe('sk-secret');
    expect(storage.entries.get(SETTINGS_KEY)).not.toContain('sk-secret');
  });

  it('is removed when saved empty', () => {
    const storage = memory({ [apiKeyEntry('venice')]: 'sk-secret' });
    saveApiKey('venice', '   ', storage);
    expect(storage.entries.has(apiKeyEntry('venice'))).toBe(false);
    expect(loadApiKey('venice', storage)).toBe('');
  });

  it('is kept for each provider on its own', () => {
    const storage = memory();
    saveApiKey('venice', 'sk-venice', storage);
    saveApiKey('payperq', 'sk-ppq', storage);
    expect(loadApiKey('venice', storage)).toBe('sk-venice');
    expect(loadApiKey('payperq', storage)).toBe('sk-ppq');
    saveApiKey('payperq', '', storage);
    expect(loadApiKey('venice', storage)).toBe('sk-venice');
    expect(loadApiKey('payperq', storage)).toBe('');
  });

  it('is simply missing when the browser refuses', () => {
    expect(loadApiKey('venice', refusing)).toBe('');
    expect(saveApiKey('venice', 'sk-secret', refusing)).toBe(false);
  });
});

describe('missingFor', () => {
  it('says what a parent still has to set before she can chat in a mode', () => {
    expect(missingFor('chat', SET_UP, '')).toBe('key');
    expect(missingFor('chat', { ...SET_UP, models: { ...SET_UP.models, chat: '' } }, 'sk-secret')).toBe('model');
    expect(missingFor('chat', SET_UP, 'sk-secret')).toBeNull();
  });

  it('keeps PayPerQ as the provider, and never draws with it, for a child or a parent', () => {
    const ppq = sanitizeSettings({ ...SET_UP, provider: 'payperq' });
    expect(ppq.provider).toBe('payperq');
    expect(ppq.models.draw).toBe('model-d');
    expect(modelFor('draw', ppq)).toBe('');
    expect(modelFor('draw', { ...ppq, parentUse: true })).toBe('');
    expect(missingFor('draw', ppq, 'sk-secret')).toBe('model');
    expect(modelFor('chat', ppq)).toBe('model-a');
    expect(modelFor('draw', SET_UP)).toBe('model-d');
    expect(sanitizeSettings({ ...SET_UP, provider: 'openai' }).provider).toBe('venice');
  });

  it('never calls a router, and calls a model that always searches only in search mode', () => {
    const sonar = { ...SET_UP, provider: 'payperq' as const, models: { chat: 'perplexity/sonar', search: 'perplexity/sonar', math: 'openai/gpt-x:online', draw: '', tools: 'auto' }, fileModel: 'perplexity/sonar' };
    for (const settings of [sonar, { ...sonar, parentUse: true as const }]) {
      expect(modelFor('chat', settings)).toBe('');
      expect(modelFor('math', settings)).toBe('');
      expect(modelFor('tools', settings)).toBe('');
      expect(fileModelFor(settings)).toBe('');
      expect(modelFor('search', settings)).toBe('perplexity/sonar');
    }
    expect(modelFor('search', { ...sonar, models: { ...sonar.models, search: 'openrouter/auto' } })).toBe('');
    for (const router of ['autoclaw/balanced', 'AutoRouter/eco', 'autoclaw', 'autorouter', 'ppq/free', '~openrouter/auto', '~~openrouter/auto', 'openrouter/free:nitro', 'openrouter/free:', 'openrouter/free:a.b', 'auto:x.y']) {
      expect(modelFor('chat', { ...sonar, models: { ...sonar.models, chat: router } })).toBe('');
    }
    // Refused already as not a call name (a space, an invisible character), before the router check.
    for (const notAName of [' AutoRouter/eco ', 'openrouter/auto\u200b']) {
      expect(modelFor('chat', { ...sonar, models: { ...sonar.models, chat: notAName } })).toBe('');
    }
    // Not a model's call name (a space, a non-ASCII letter): never called, router or not.
    for (const odd of ['model a', 'מודל', 'model-a\u200b']) {
      expect(modelFor('chat', { ...SET_UP, models: { ...SET_UP.models, chat: odd } })).toBe('');
      expect(fileModelFor({ ...SET_UP, fileModel: odd })).toBe('');
    }
    expect(missingFor('chat', sonar, 'sk-secret')).toBe('model');
  });
});

describe('the model for files', () => {
  it('is absent until the parent names one, and is kept once named', () => {
    expect(loadSettings(memory())).not.toHaveProperty('fileModel');
    expect(sanitizeSettings({ ...SET_UP, fileModel: '   ' })).not.toHaveProperty('fileModel');
    expect(sanitizeSettings({ ...SET_UP, fileModel: 42 })).not.toHaveProperty('fileModel');
    const storage = memory();
    saveSettings({ ...SET_UP, fileModel: ' vision-model ' }, storage);
    expect(loadSettings(storage).fileModel).toBe('vision-model');
    expect(sanitizeSettings({ fileModel: 'x'.repeat(MAX_MODEL_CHARS + 50) }).fileModel).toHaveLength(MAX_MODEL_CHARS);
  });

  it('keeps how many pictures it reads only together with it, as a whole number', () => {
    expect(sanitizeSettings({ ...SET_UP, fileModel: 'reader', fileModelImages: 10 }).fileModelImages).toBe(10);
    expect(sanitizeSettings({ ...SET_UP, fileModelImages: 10 })).not.toHaveProperty('fileModelImages');
    for (const odd of [0, -2, 2.5, '10', null]) expect(sanitizeSettings({ ...SET_UP, fileModel: 'reader', fileModelImages: odd })).not.toHaveProperty('fileModelImages');
    expect(sanitizeSettings({ ...SET_UP, fileModel: 'reader', fileModelImages: 1e9 }).fileModelImages).toBe(100);
  });

  it('lets her attach as many pictures as the model reads, at most 5, and 1 when that is not known', () => {
    expect(pictureLimitFor({ ...SET_UP, fileModel: 'reader' })).toBe(1);
    expect(pictureLimitFor({ ...SET_UP, fileModel: 'reader', fileModelImages: 3 })).toBe(3);
    expect(pictureLimitFor({ ...SET_UP, fileModel: 'reader', fileModelImages: 20 })).toBe(5);
  });
});


describe('uncensored models', () => {
  const MARKED: Settings = { ...SET_UP, models: { ...SET_UP.models, chat: 'wild-model' }, fileModel: 'wild-reader', uncensored: ['wild-model', 'wild-reader'] };

  it('knows one by the mark saved with it, or by a name that says so', () => {
    expect(isUncensored('wild-model', MARKED)).toBe(true);
    expect(isUncensored('model-b', MARKED)).toBe(false);
    expect(isUncensored('venice-uncensored', SET_UP)).toBe(true);
    expect(isUncensored('some-abliterated-model', SET_UP)).toBe(true);
    expect(isUncensored('', MARKED)).toBe(false);
  });

  it('never gives one to a call while the app is used by a child: its mode counts as not set up', () => {
    expect(modelFor('chat', MARKED)).toBe('');
    expect(missingFor('chat', MARKED, 'sk-secret')).toBe('model');
    expect(fileModelFor(MARKED)).toBe('');
    // The other modes are untouched.
    expect(modelFor('search', MARKED)).toBe('model-b');
    expect(missingFor('search', MARKED, 'sk-secret')).toBeNull();

    const named: Settings = { ...SET_UP, models: { ...SET_UP.models, draw: 'paint-uncensored' }, fileModel: 'reader-abliterated' };
    expect(modelFor('draw', named)).toBe('');
    expect(missingFor('draw', named, 'sk-secret')).toBe('model');
    expect(fileModelFor(named)).toBe('');
  });

  it("gives it in a parent's own use only", () => {
    const parent: Settings = { ...MARKED, parentUse: true };
    expect(modelFor('chat', parent)).toBe('wild-model');
    expect(missingFor('chat', parent, 'sk-secret')).toBeNull();
    expect(fileModelFor(parent)).toBe('wild-reader');
  });

  it('gives an ordinary model either way, and no model for files when none is named', () => {
    expect(modelFor('chat', SET_UP)).toBe('model-a');
    expect(modelFor('chat', { ...SET_UP, parentUse: true })).toBe('model-a');
    expect(fileModelFor(SET_UP)).toBe('');
    expect(fileModelFor({ ...SET_UP, fileModel: 'reader' })).toBe('reader');
  });

  it('keeps the marks through saving, only for models that are chosen, each once', () => {
    const storage = memory();
    saveSettings({ ...MARKED, uncensored: ['wild-model', ' wild-model ', 'not-chosen', 'wild-reader'] }, storage);
    expect(loadSettings(storage).uncensored).toEqual(['wild-model', 'wild-reader']);
    expect(sanitizeSettings({ ...SET_UP, uncensored: ['not-chosen'] })).not.toHaveProperty('uncensored');
    expect(sanitizeSettings({ ...SET_UP, uncensored: 'model-a' })).not.toHaveProperty('uncensored');
    expect(sanitizeSettings({ ...SET_UP, uncensored: [7, null, {}] })).not.toHaveProperty('uncensored');
    expect(sanitizeSettings(SET_UP)).not.toHaveProperty('uncensored');
  });
});

describe('zero data retention models', () => {
  const TAGGED: Settings = { ...SET_UP, provider: 'payperq', models: { ...SET_UP.models, chat: 'ppq-zdr' }, zdr: ['ppq-zdr'] };

  it('knows one only by the tag saved with it, never by its name', () => {
    expect(isZdr('ppq-zdr', TAGGED)).toBe(true);
    expect(isZdr('model-b', TAGGED)).toBe(false);
    expect(isZdr('zdr-model', SET_UP)).toBe(false);
    expect(isZdr('', TAGGED)).toBe(false);
    // The tag is PayPerQ's: with Venice as the provider it counts for nothing.
    expect(isZdr('ppq-zdr', { ...TAGGED, provider: 'venice' })).toBe(false);
  });

  it("never calls a ZDR model that may be Claude Opus 4.8 in search mode, where PayPerQ would drop ZDR", () => {
    const opus: Settings = { ...TAGGED, models: { ...TAGGED.models, search: 'anthropic/claude-opus-4.8', chat: 'anthropic/claude-opus-4.8' }, zdr: ['anthropic/claude-opus-4.8'] };
    expect(modelFor('search', opus)).toBe('');
    // Without search it goes, with ZDR.
    expect(modelFor('chat', opus)).toBe('anthropic/claude-opus-4.8');
    // Untagged, it goes in search too: no ZDR is asked for, so none is dropped.
    expect(modelFor('search', { ...opus, zdr: undefined })).toBe('anthropic/claude-opus-4.8');
  });

  it('keeps the tags through saving, only for models that are chosen, each once', () => {
    const storage = memory();
    saveSettings({ ...TAGGED, zdr: ['ppq-zdr', ' ppq-zdr ', 'not-chosen'] }, storage);
    expect(loadSettings(storage).zdr).toEqual(['ppq-zdr']);
    expect(sanitizeSettings({ ...SET_UP, zdr: ['not-chosen'] })).not.toHaveProperty('zdr');
    expect(sanitizeSettings({ ...SET_UP, zdr: 'model-a' })).not.toHaveProperty('zdr');
    expect(sanitizeSettings({ ...SET_UP, zdr: [7, null, {}] })).not.toHaveProperty('zdr');
    expect(sanitizeSettings(SET_UP)).not.toHaveProperty('zdr');
  });
});

describe('end-to-end encrypted models', () => {
  const TAGGED: Settings = { ...SET_UP, models: { ...SET_UP.models, chat: 'private-model-1' }, e2ee: ['private-model-1'] };

  it('knows one only by the tag saved with it, never by its name', () => {
    expect(isE2ee('private-model-1', TAGGED)).toBe(true);
    expect(isE2ee('model-b', TAGGED)).toBe(false);
    expect(isE2ee('e2ee-qwen3-6-35b-a3b', SET_UP)).toBe(false);
    expect(isE2ee('', TAGGED)).toBe(false);
  });

  it('keeps the tags through saving, only for models that are chosen, each once', () => {
    const storage = memory();
    saveSettings({ ...TAGGED, e2ee: ['private-model-1', ' private-model-1 ', 'not-chosen'] }, storage);
    expect(loadSettings(storage).e2ee).toEqual(['private-model-1']);
    expect(sanitizeSettings({ ...SET_UP, e2ee: ['not-chosen'] })).not.toHaveProperty('e2ee');
    expect(sanitizeSettings({ ...SET_UP, e2ee: 'model-a' })).not.toHaveProperty('e2ee');
    expect(sanitizeSettings({ ...SET_UP, e2ee: [7, null, {}] })).not.toHaveProperty('e2ee');
    expect(sanitizeSettings(SET_UP)).not.toHaveProperty('e2ee');
  });

  it('is not a reason to give an uncensored model to a child', () => {
    const both: Settings = { ...TAGGED, uncensored: ['private-model-1'] };
    expect(modelFor('chat', both)).toBe('');
  });
});

describe('tool servers', () => {
  const SCHEMA = { type: 'object', properties: { query: { type: 'string' } } };
  const geocode = { name: 'geocode', description: 'Find a place', parameters: SCHEMA };
  const directions = { name: 'directions', description: 'Routes', parameters: SCHEMA };
  const WITH_TOOLS: Settings = {
    ...DEFAULT_SETTINGS,
    models: { ...DEFAULT_SETTINGS.models, chat: 'tool-model' },
    functionCalling: ['tool-model'],
    toolServers: [{ url: 'https://transit.foondy.uk/mcp', token: 'tok', tools: [geocode, directions], on: ['geocode'], audience: 'kid' }],
  };

  it('keep a server on the tools domain with its token, its cleaned tools and only listed tools on', () => {
    const saved = sanitizeSettings({
      ...WITH_TOOLS,
      toolServers: [
        { url: 'https://transit.foondy.uk/mcp', token: ' tok ', tools: [geocode, directions, { name: 'bad name' }], on: ['geocode', 'geocode', 'unknown', 7] },
        { url: 'https://transit.foondy.uk/mcp', tools: [] },
        { url: 'https://evil.example.com/mcp', tools: [geocode], on: ['geocode'] },
        { url: 'https://weather.foondy.uk/mcp', token: 'bad token\n', tools: 'nope', on: 'all' },
        null,
      ],
    });
    expect(saved.toolServers).toEqual([
      { url: 'https://transit.foondy.uk/mcp', token: 'tok', tools: [geocode, directions], on: ['geocode'] },
      { url: 'https://weather.foondy.uk/mcp', tools: [], on: [] },
    ]);
    expect(sanitizeSettings({ ...WITH_TOOLS, toolServers: 'x' })).not.toHaveProperty('toolServers');
  });

  it('keep at most 10 servers', () => {
    const many = Array.from({ length: 15 }, (_, i) => ({ url: `https://s${i}.foondy.uk/mcp`, tools: [] }));
    expect(sanitizeSettings({ toolServers: many }).toolServers).toHaveLength(10);
  });

  it('come back as they were saved', () => {
    const storage = memory();
    expect(saveSettings(WITH_TOOLS, storage)).toBe(true);
    expect(loadSettings(storage)).toEqual(WITH_TOOLS);
  });

  it('give a call only the tools that are on, and only for a model tagged as able to call tools', () => {
    expect(canCallTools('tool-model', WITH_TOOLS)).toBe(true);
    expect(toolsFor('tool-model', WITH_TOOLS, 'kid')).toEqual([{ server: 'https://transit.foondy.uk/mcp', token: 'tok', spec: geocode }]);
    expect(toolsFor('other-model', WITH_TOOLS, 'kid')).toEqual([]);
    expect(toolsFor('', WITH_TOOLS, 'kid')).toEqual([]);
    expect(canCallTools('', WITH_TOOLS)).toBe(false);
    expect(toolsFor('tool-model', { ...WITH_TOOLS, functionCalling: undefined }, 'kid')).toEqual([]);
  });

  it('give each tool name once, from the first server that has it on', () => {
    const second = { url: 'https://other.foondy.uk/mcp', tools: [geocode, directions], on: ['geocode', 'directions'] };
    const settings: Settings = { ...WITH_TOOLS, toolServers: [...(WITH_TOOLS.toolServers ?? []), second] };
    expect(toolsFor('tool-model', settings, 'parent')).toEqual([
      { server: 'https://transit.foondy.uk/mcp', token: 'tok', spec: geocode },
      { server: 'https://other.foondy.uk/mcp', token: '', spec: directions },
    ]);
  });

  it('offer at most 20 tools to one call', () => {
    const tools = Array.from({ length: 30 }, (_, i) => ({ name: `t${i}`, description: '', parameters: SCHEMA }));
    const settings: Settings = { ...WITH_TOOLS, toolServers: [{ url: 'https://many.foondy.uk/mcp', tools, on: tools.map((t) => t.name) }] };
    expect(toolsFor('tool-model', settings, 'parent')).toHaveLength(20);
  });

  it('make the tools mode ready only with a tool-calling model and a tool that is on', () => {
    const ready: Settings = { ...WITH_TOOLS, models: { ...WITH_TOOLS.models, tools: 'tool-model' } };
    expect(missingFor('tools', ready, 'sk')).toBeNull();
    expect(missingFor('tools', ready, '')).toBe('key');
    expect(missingFor('tools', { ...ready, models: { ...ready.models, tools: '' } }, 'sk')).toBe('model');
    expect(missingFor('tools', { ...ready, functionCalling: undefined }, 'sk')).toBe('model');
    expect(missingFor('tools', { ...ready, toolServers: [{ url: 'https://transit.foondy.uk/mcp', tools: [geocode], on: [] }] }, 'sk')).toBe('model');
    expect(missingFor('tools', { ...ready, uncensored: ['tool-model'] }, 'sk')).toBe('model');
  });

  it('keep the tool-calling tags only for models that are chosen', () => {
    expect(sanitizeSettings({ ...WITH_TOOLS, functionCalling: ['tool-model', 'not-chosen', 'tool-model'] }).functionCalling).toEqual(['tool-model']);
  });
  describe('marked hers or a parent\'s own', () => {
    const KID = 'https://transit.foondy.uk/mcp';
    const PARENT = 'https://notes.foondy.uk/mcp';
    const OTHER = 'https://other.foondy.uk/mcp';
    const read = { name: 'read_note', description: 'Reads a note', parameters: SCHEMA };
    const write = { name: 'add_to_inbox', description: 'Adds to the inbox', parameters: SCHEMA };
    const MARKED: Settings = {
      ...DEFAULT_SETTINGS,
      models: { ...DEFAULT_SETTINGS.models, tools: 'tool-model' },
      functionCalling: ['tool-model'],
      parentUse: true,
      toolServers: [
        { url: KID, tools: [geocode], on: ['geocode'], audience: 'kid' },
        { url: PARENT, token: 'notes-token', tools: [read], on: ['read_note'], audience: 'parent' },
        { url: OTHER, tools: [write], on: ['add_to_inbox'] },
      ],
      skills: [
        { id: 'notes', name: 'Notes', description: '', body: 'Use my notes.', servers: [PARENT] },
        { id: 'kid-only', name: 'Hers', description: '', body: 'x', servers: [KID] },
        { id: 'gone', name: 'Gone', description: '', body: 'x', servers: ['https://gone.foondy.uk/mcp'] },
        { id: 'plain', name: 'Plain', description: '', body: 'x' },
      ],
    };
    const names = (tools: { spec: { name: string } }[]) => tools.map((tool) => tool.spec.name);

    it('count as hers only when marked exactly kid; anything else is no mark', () => {
      const saved = sanitizeSettings({ toolServers: [{ url: KID, tools: [], audience: 'kid' }, { url: PARENT, tools: [], audience: 'parent' }, { url: OTHER, tools: [], audience: 'KID' }] }).toolServers ?? [];
      expect(saved.map((server) => server.audience)).toEqual(['kid', 'parent', undefined]);
      expect(saved.map(isKidServer)).toEqual([true, false, false]);
      expect(sanitizeSettings({ toolServers: [{ url: KID, tools: [], audience: ['kid'] }] }).toolServers?.[0]).not.toHaveProperty('audience');
    });

    it('give her only tools on servers marked hers; a parent\'s own chat gets both marks', () => {
      expect(names(enabledTools(MARKED, 'kid'))).toEqual(['geocode']);
      expect(names(enabledTools(MARKED, 'parent'))).toEqual(['geocode', 'read_note', 'add_to_inbox']);
      // A tool that is off is never offered, whoever the call is for.
      const off: Settings = { ...MARKED, toolServers: MARKED.toolServers!.map((server) => ({ ...server, on: [] })) };
      expect(enabledTools(off, 'parent')).toEqual([]);
    });

    it('narrow a parent\'s call to the skill\'s servers, only to a parent\'s own ones, and only to tools that are on', () => {
      expect(names(enabledTools(MARKED, 'parent', [PARENT]))).toEqual(['read_note']);
      expect(enabledTools(MARKED, 'parent', [PARENT])[0].token).toBe('notes-token');
      // Her server, or an address the settings no longer hold, offers nothing.
      expect(enabledTools(MARKED, 'parent', [KID])).toEqual([]);
      expect(enabledTools(MARKED, 'parent', ['https://gone.foondy.uk/mcp'])).toEqual([]);
      // An empty list narrows nothing; a skill never widens her call.
      expect(names(enabledTools(MARKED, 'parent', []))).toEqual(['geocode', 'read_note', 'add_to_inbox']);
      expect(names(enabledTools(MARKED, 'kid', [PARENT]))).toEqual(['geocode']);
    });

    it('callFor: her use and her chats get her servers only; a parent\'s own chat gets the skill\'s', () => {
      expect(names(callFor('tools', { ...MARKED, parentUse: undefined }, { parentUse: true, skillId: 'notes' }).tools)).toEqual(['geocode']);
      expect(names(callFor('tools', MARKED, {}).tools)).toEqual(['geocode']);
      expect(names(callFor('tools', MARKED, { skillId: 'notes' }).tools)).toEqual(['geocode']);
      expect(names(callFor('tools', MARKED, { parentUse: true }).tools)).toEqual(['geocode', 'read_note', 'add_to_inbox']);
      expect(names(callFor('tools', MARKED, { parentUse: true, skillId: 'notes' }).tools)).toEqual(['read_note']);
      expect(names(callFor('tools', MARKED, { parentUse: true, skillId: 'plain' }).tools)).toEqual(['geocode', 'read_note', 'add_to_inbox']);
      expect(callFor('tools', MARKED, { parentUse: true, skillId: 'kid-only' }).tools).toEqual([]);
      expect(callFor('tools', MARKED, { parentUse: true, skillId: 'gone' }).tools).toEqual([]);
      // A skill the settings no longer hold narrows nothing.
      expect(names(callFor('tools', MARKED, { parentUse: true, skillId: 'deleted' }).tools)).toEqual(['geocode', 'read_note', 'add_to_inbox']);
      // Other modes carry no tools, with or without a skill.
      expect(callFor('chat', { ...MARKED, models: { ...MARKED.models, chat: 'tool-model' } }, { parentUse: true, skillId: 'notes' }).tools).toEqual([]);
      // The tools pick goes the same way.
      const toolsPick: ToolsPick = { provider: 'venice', model: 'glm', functionCalling: true };
      expect(names(callFor('tools', MARKED, { parentUse: true, toolsPick, skillId: 'notes' }).tools)).toEqual(['read_note']);
      expect(missingForCall('tools', callFor('tools', MARKED, { parentUse: true, toolsPick, skillId: 'gone' }), 'sk')).toBe('model');
    });

    it('missingFor: her tools mode is not set up with only a parent\'s servers', () => {
      const parentsOnly: Settings = { ...MARKED, parentUse: undefined, toolServers: MARKED.toolServers!.filter((server) => server.url !== KID) };
      expect(missingFor('tools', parentsOnly, 'sk')).toBe('model');
      expect(missingFor('tools', { ...MARKED, parentUse: undefined }, 'sk')).toBeNull();
      expect(missingForCall('tools', callFor('tools', { ...parentsOnly, parentUse: true }, { parentUse: true }), 'sk')).toBeNull();
      expect(missingForCall('tools', callFor('tools', parentsOnly, { parentUse: true }), 'sk')).toBe('model');
    });

    it('a skill keeps only tool-domain addresses, each once', () => {
      const saved = sanitizeSettings({ skills: [{ id: 'a', name: 'A', body: 'b', servers: [PARENT, PARENT, 'https://evil.example.com/mcp', 3, OTHER] }] });
      expect(saved.skills?.[0].servers).toEqual([PARENT, OTHER]);
      expect(sanitizeSettings({ skills: [{ id: 'a', name: 'A', body: 'b', servers: ['nope'] }] }).skills?.[0]).not.toHaveProperty('servers');
      expect(sanitizeSettings({ skills: [{ id: 'a', name: 'A', body: 'b', servers: 'x' }] }).skills?.[0]).not.toHaveProperty('servers');
    });
  });
});
