/**
 * The provider's list of models, as the parent area's picker shows it. Everything here comes
 * from the provider's answer, so it is cleaned before it reaches the screen: only the fields
 * below are kept, texts are cut and stripped of control characters, and anything of the
 * wrong type is dropped. Nothing of it is sent anywhere or stored, except the name of the
 * model the parent picks (and whether it is uncensored), in the settings.
 * Docs: https://docs.venice.ai/api-reference/endpoint/models/list
 */

export type ModelKind = 'text' | 'image';

/** In USD for a million tokens: the cheapest and the dearest of input, output and the two cache prices. */
export interface PriceRange {
  min: number;
  max: number;
}

export interface ModelInfo {
  /** The name a call is made with. */
  id: string;
  /** The name shown to the parent. */
  name: string;
  kind: ModelKind;
  /**
   * "private": the provider keeps nothing. "anonymized": the model's own company sees the text,
   * not who sent it. "zdr" (PayPerQ's `privacyLevel` `zdr`): the provider reads the text and
   * promises by contract to keep none of it; saved with the choice, and its chat calls then ask
   * for zero data retention (`provider: { zdr: true }`), so PayPerQ refuses the call rather than
   * route it to an endpoint that keeps data. Venice never gives it.
   */
  privacy: 'private' | 'anonymized' | 'zdr' | null;
  /** The provider marks it as uncensored: offered only in a parent's own use. */
  uncensored: boolean;
  /** Runs in a trusted execution environment that can be attested. */
  tee: boolean;
  /** Supports end-to-end encryption (`supportsE2EE`): saved with the choice, and the app then encrypts its chat calls (packages/llm-providers/src/e2ee.ts). */
  e2ee: boolean;
  /** Can search the web: what search mode needs. */
  webSearch: boolean;
  /** Can read pictures: what a model for attached files needs. */
  vision: boolean;
  /** Can call tools (`supportsFunctionCalling`): what the tools mode needs. Saved with the choice, never guessed from the name. */
  functionCalling: boolean;
  /**
   * The most pictures it reads in one message: the provider's `maxImages` when it says the
   * model takes more than one (`supportsMultipleImages`), otherwise 1. Saved with the choice
   * of the model for files.
   */
  maxImages: number;
  /** Absent from the provider's answer for some models (and for image models, which are priced per picture). */
  price: PriceRange | null;
}

/** The parent area's model fields: one per mode, and the one for attached files. */
export type ModelField = 'chat' | 'search' | 'math' | 'draw' | 'tools' | 'files';

/** More models than this in one answer are not kept. */
export const MAX_MODELS = 1_000;
/** As long as a model name in the settings may be (src/storage/settings.ts). */
export const MAX_MODEL_ID_CHARS = 200;
export const MAX_MODEL_NAME_CHARS = 80;

/** More pictures than this in one message are never asked for, whatever a model's entry says. */
export const MAX_LISTED_IMAGES = 100;

/** The most pictures a model reads in one message, from its capabilities: 1 unless the provider says more. */
function maxImagesOf(capabilities: Record<string, unknown>): number {
  const max = capabilities.maxImages;
  if (capabilities.supportsMultipleImages !== true || typeof max !== 'number' || !Number.isInteger(max) || max < 1) return 1;
  return Math.min(max, MAX_LISTED_IMAGES);
}

/** Printable ASCII with no spaces: what a model's name in a call looks like. */
const MODEL_ID = /^[\x21-\x7e]+$/;

/** A model's call name as it may be kept with an answer and shown: printable ASCII, no spaces, not over-long. */
export function isModelId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_MODEL_ID_CHARS && MODEL_ID.test(value);
}

/** A control character, or a mark that changes the direction of the text around it. */
function unshown(code: number): boolean {
  return code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x61c || code === 0x200e || code === 0x200f || (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069);
}

/** A name from the provider as it may be shown: no control or direction characters, cut short. */
function shownName(value: unknown): string {
  if (typeof value !== 'string') return '';
  let name = '';
  // Only the start of an over-long name is looked at.
  for (let at = 0; at < Math.min(value.length, MAX_MODEL_NAME_CHARS * 4); at += 1) {
    if (!unshown(value.charCodeAt(at))) name += value[at];
  }
  return name.trim().slice(0, MAX_MODEL_NAME_CHARS);
}

/**
 * A model's name says it is uncensored ("venice-uncensored", "...-abliterated"). For a name
 * the parent typed by hand, which has no mark from the provider's list.
 */
export function looksUncensored(model: string): boolean {
  return /uncensored|abliterat/i.test(model);
}

/**
 * A model that searches the web on every call, whatever it is asked: Perplexity's (Sonar), or
 * any name with `:online`, which PayPerQ reads as "search first". Offered and called only in
 * search mode, so what she writes elsewhere never reaches a search engine.
 */
export function alwaysSearches(model: string): boolean {
  return /perplexity|sonar|:online(?![a-z0-9])/i.test(model);
}

/**
 * A router that picks another model for each call: nothing about the model that answers can be
 * checked. `auto`, `openrouter/auto`, PayPerQ's smart routers `autoclaw/*` and `autorouter/*`
 * (ppq-enclave-proxy, smartRouting.mjs `isSmartRoutingModel`, eligibility.mjs `isRouterModel`),
 * and the free aliases `ppq/free` and `openrouter/free` (eligibility.mjs `isFree`), which also
 * pick the model per call, also with a `:variant` suffix. Judged without OpenRouter's `~` alias
 * prefix, as PayPerQ judges ids (upstreamBinding.mjs `bindingModelId`), so `~openrouter/auto` is
 * a router too; every leading `~` and the spaces around it go, so `~~` or `~ ` can't hide one.
 */
export function isRouterModel(model: string): boolean {
  const id = model.trim().replace(/^~+/, '').trim();
  return (
    // Any suffix after ':' (even an empty one), and the smart routers alone or with anything after
    // '/': a router check fails closed, since a name it lets through is called.
    /^(?:[^/]*\/)?auto(?::[^/]*)?$/i.test(id) ||
    /^auto(?:claw|router)(?:\/|$)/i.test(id) ||
    /^(?:ppq|openrouter)\/free(?::[^/]*)?$/i.test(id)
  );
}

/**
 * Names PayPerQ's makers give models that rarely refuse, without saying "uncensored". PayPerQ
 * has no mark for them, so a model named so is treated as uncensored: never offered to her.
 */
const LOW_REFUSAL = /dolphin|hermes|refusal|nsfw|roleplay|erotic/i;

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

function priceOf(pricing: unknown): PriceRange | null {
  const prices = ['input', 'output', 'cache_input', 'cache_write']
    .map((part) => record(record(pricing)[part]).usd)
    .filter((usd): usd is number => typeof usd === 'number' && Number.isFinite(usd) && usd >= 0);
  return prices.length > 0 ? { min: Math.min(...prices), max: Math.max(...prices) } : null;
}

/**
 * Makes the picker's list out of the provider's answer (`{ data: [...] }`) to a request for
 * one kind of model. Offline models are left out, and so is anything that is not a model of
 * that kind with a usable name. Never throws.
 */
export function sanitizeModels(raw: unknown, kind: ModelKind): ModelInfo[] {
  const data = record(raw).data;
  if (!Array.isArray(data)) return [];
  const models: ModelInfo[] = [];
  const seen = new Set<string>();
  for (const entry of data) {
    if (models.length >= MAX_MODELS) break;
    const { id, type, model_spec } = record(entry);
    if (typeof id !== 'string' || id.length > MAX_MODEL_ID_CHARS || !MODEL_ID.test(id) || seen.has(id)) continue;
    if (type !== undefined && type !== kind) continue;
    const spec = record(model_spec);
    if (spec.offline === true) continue;
    const capabilities = record(spec.capabilities);
    const name = shownName(spec.name);
    seen.add(id);
    models.push({
      id,
      name: name || id,
      kind,
      privacy: spec.privacy === 'private' || spec.privacy === 'anonymized' ? spec.privacy : null,
      uncensored: spec.uncensored === true || looksUncensored(id),
      tee: capabilities.supportsTeeAttestation === true,
      e2ee: capabilities.supportsE2EE === true,
      webSearch: capabilities.supportsWebSearch === true,
      vision: capabilities.supportsVision === true,
      functionCalling: capabilities.supportsFunctionCalling === true,
      maxImages: maxImagesOf(capabilities),
      price: kind === 'text' ? priceOf(spec.pricing) : null,
    });
  }
  return models;
}

/** PayPerQ's prices: numbers (or null) in USD for a million tokens, each in its own field. */
function ppqPriceOf(pricing: unknown): PriceRange | null {
  const value = record(pricing);
  const prices = ['input_per_1M_tokens', 'output_per_1M_tokens', 'cache_read_per_1M_tokens', 'cache_write_per_1M_tokens']
    .map((part) => value[part])
    .filter((usd): usd is number => typeof usd === 'number' && Number.isFinite(usd) && usd >= 0);
  return prices.length > 0 ? { min: Math.min(...prices), max: Math.max(...prices) } : null;
}

/**
 * Makes the picker's list out of PayPerQ's answer to `GET /v1/models` (`{ data: [...] }`).
 * Only chat models: the app doesn't draw with PayPerQ (packages/llm-providers/src/catalog.ts). A model with no
 * `architecture`, and a router (`auto`), are left out: a router picks some other model per
 * call, so nothing about the model that answers could be checked. Never throws.
 * - privacy: `zdr` is its own value, shown as ZDR (its provider reads the text and promises by
 *   contract to keep none of it; calls then ask for zero data retention), `e2e` (runs in a
 *   Tinfoil enclave, by PayPerQ's word) as private and TEE, `anon` as anonymized. The app
 *   does no encryption of its own with PayPerQ, so `e2ee` stays false: PayPerQ's own enclave
 *   seals the call.
 * - web search: any PayPerQ model can search, through its `web` plugin.
 * - uncensored: by its name only (PayPerQ has no mark for it): its id, name or maker, also
 *   names of models that rarely refuse (`LOW_REFUSAL`).
 * Docs: https://ppq.ai/api-docs ("Models endpoint")
 */
export function sanitizePpqModels(raw: unknown): ModelInfo[] {
  const data = record(raw).data;
  if (!Array.isArray(data)) return [];
  const models: ModelInfo[] = [];
  const seen = new Set<string>();
  for (const entry of data) {
    if (models.length >= MAX_MODELS) break;
    const value = record(entry);
    const { id, type } = value;
    if (typeof id !== 'string' || id.length > MAX_MODEL_ID_CHARS || !MODEL_ID.test(id) || seen.has(id)) continue;
    if (type !== 'chat' || isRouterModel(id)) continue;
    const architecture = record(value.architecture);
    const inputs = Array.isArray(architecture.input_modalities) ? architecture.input_modalities : null;
    if (inputs === null) continue;
    const parameters = Array.isArray(value.supported_parameters) ? value.supported_parameters : [];
    const name = shownName(value.name);
    const maker = typeof value.owned_by === 'string' ? value.owned_by.slice(0, MAX_MODEL_NAME_CHARS) : '';
    const level = value.privacyLevel;
    seen.add(id);
    models.push({
      id,
      name: name || id,
      kind: 'text',
      privacy: level === 'zdr' ? 'zdr' : level === 'e2e' ? 'private' : level === 'anon' ? 'anonymized' : null,
      uncensored: looksUncensored(`${id} ${name} ${maker}`) || LOW_REFUSAL.test(`${id} ${name} ${maker}`),
      tee: level === 'e2e',
      e2ee: false,
      webSearch: true,
      vision: inputs.includes('image'),
      functionCalling: parameters.includes('tools'),
      // PayPerQ doesn't say how many pictures a model reads in one message.
      maxImages: 1,
      price: ppqPriceOf(value.pricing),
    });
  }
  return models;
}

/**
 * The models a field can use: image models for drawing and text models elsewhere, only
 * models that search the web for search mode, only models that read pictures for attached
 * files, only models that can call tools for the tools mode; a model that always searches only for search mode. Uncensored models are offered only when `withUncensored` (a parent's own use).
 */
export function modelsFor(field: ModelField, models: readonly ModelInfo[], withUncensored: boolean): ModelInfo[] {
  return models.filter(
    (model) =>
      model.kind === (field === 'draw' ? 'image' : 'text') &&
      (field !== 'search' || model.webSearch) &&
      (field === 'search' || !alwaysSearches(model.id)) &&
      (field !== 'files' || model.vision) &&
      (field !== 'tools' || model.functionCalling) &&
      (withUncensored || !model.uncensored),
  );
}

/**
 * Could be Claude Opus 4.8, for which PayPerQ drops a caller's `zdr` when the call searches the web
 * (ppq-enclave-proxy, routing.mjs `opus48Web`). PayPerQ resolves aliases on a server the phone
 * can't see, so this errs wide: "opus" in the name, and either the version 4.8 (or 4-8) anywhere,
 * any letter case and suffix (also `opus.4.8`, `04.8`, `4_8`), or an alias (`~` before it, or
 * "latest" in it), or no version that rules 4.8 out: another full version (`4.5`, `4-5-2025…`),
 * or a single-digit main version other than 4 next to "opus" (`claude-opus-5`, `claude-3-opus`).
 * A run of digits (`opus-48`) rules nothing out, and a date (`20261201`, `2026-12-01`) is set
 * aside before looking for a version, since it could stand for the newest model; so
 * `claude-opus-4-20250514` counts too. 4.80 and 4.08 count as 4.8.
 * `claude-opus-4` and a bare `opus` still count. A name caught wrongly is only refused with ZDR and
 * search; it is never sent without ZDR. (No regex lookbehind: older iPhones lack it.)
 */
export function mayBeOpus48(model: string): boolean {
  const name = model.trim().toLowerCase();
  if (!name.includes('opus')) return false;
  if (/(?:^|[^\d.]|(?:^|\D)\.)0?4[._-]?0?80*(?!\d)/.test(name)) return true;
  if (name.startsWith('~') || name.includes('latest')) return true;
  // A date says nothing about the version: set it aside, so its dashes aren't read as one.
  const undated = name.replace(/(?:19|20)\d\d[-._]?\d\d[-._]?\d\d/g, '#');
  if (/\d[.-]\d/.test(undated)) return false;
  const main = /opus[-_ ]?(\d)(?!\d)/.exec(undated)?.[1] ?? /(?:^|\D)(\d)[-_ ]?opus/.exec(undated)?.[1];
  if (main !== undefined) return main === '4';
  return true;
}

/** The tags a model shows (src/ui/ModelField.tsx), in lower case, as words the filter can find. */
export function tagWords(model: ModelInfo): string[] {
  return [
    ...(model.privacy ? [model.privacy] : []),
    ...(model.uncensored ? ['uncensored'] : []),
    ...(model.tee ? ['tee'] : []),
    ...(model.e2ee ? ['e2ee'] : []),
  ];
}

/**
 * The models that hold every word that was typed, in any letter case and any order: as part of
 * the shown name or the call name, or as a whole tag (`e2ee`, `private`, `uncensored`…). A tag
 * must be typed whole, so a short word such as "e" doesn't match every tagged model.
 */
export function filterModels(models: readonly ModelInfo[], typed: string): ModelInfo[] {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  return models.filter((model) => {
    const names = `${model.name} ${model.id}`.toLowerCase();
    const tags = tagWords(model);
    return words.every((word) => names.includes(word) || tags.includes(word));
  });
}

/** Two digits after the dot; a price under a cent keeps its first two digits instead of becoming 0.00. */
function amount(usd: number): string {
  if (usd === 0 || usd >= 0.01) return usd.toFixed(2);
  const small = Number(usd.toPrecision(2))
    .toFixed(10)
    .replace(/0+$/, '');
  // Too small to show in ten digits: nothing, for any real use.
  return small.endsWith('.') ? '0.00' : small;
}

/** "USD 0.03-1.25 / 1M": the price range for a million tokens, cache included. */
export function priceText(price: PriceRange): string {
  const range = price.min === price.max ? amount(price.min) : `${amount(price.min)}-${amount(price.max)}`;
  return `USD ${range} / 1M`;
}
