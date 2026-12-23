import { AI_PROVIDERS, canDraw, type AiProviderId } from '@castroi/llm-providers';
import { HIDDEN, redactSecret } from '@castroi/llm-providers';
import { alwaysSearches, isModelId, isRouterModel, looksUncensored, MAX_LISTED_IMAGES, mayBeOpus48 } from '@castroi/llm-providers';
import { MAX_TOKEN_CHARS, MAX_TOOL_SERVERS, MAX_TOOLS_OFFERED, MAX_TOOLS_OFFERED_CHARS, sanitizeTools, toolServerUrl, type EnabledTool, type ToolSpec } from '@castroi/llm-providers';
import { TOOLS_DOMAIN } from '../ai/toolsDomain';
import { MAX_PICTURES } from '../core/attachment';
import { canSearchAuto, isSkillId, MAX_SKILL_NAME_CHARS, skillNameOf, type Chat, type SearchChoice } from '../core/chat';
import { MODES, type ModeId } from '../core/modes';
import { isMemoryMode, type MemoryMode, type MemoryNotes } from '../core/memory';
import { cut } from '../core/text';
import { LAST_PICKS_KEY } from './lastPicks';
import { TOOL_LOG_KEY } from './toolLog';
import { MEMORY_KEY } from './memory';
import { STARRED_MODELS_KEY } from './starredModels';

/** A tool server the parent added (packages/llm-providers/src/tools.ts): its address, its token, its tools as last loaded, and which are on. */
export interface ToolServer {
  /** Always on the tools domain (`toolServerUrl`). */
  url: string;
  /** Sent only to this server. Absent = none. Never in a chat or a backup. */
  token?: string;
  /** As the server listed them when the parent last saved them, cleaned: what the parent approved. */
  tools: ToolSpec[];
  /** The names of the tools the parent turned on; a new tool starts off. */
  on: string[];
  /**
   * Whose server it is: `kid` = hers (her tools mode may use it), `parent` = a parent's own (only a
   * parent's own chats in a parent's own use reach it). Absent = not marked yet, which counts as a
   * parent's own (`isKidServer`): only what the parent marked hers ever reaches her.
   */
  audience?: ToolAudience;
}

/** Who a tool server is for, and who a call is for (`enabledTools`). */
export type ToolAudience = 'kid' | 'parent';

/** A server counts as hers only when it is marked exactly `kid`. */
export function isKidServer(server: Pick<ToolServer, 'audience'>): boolean {
  return server.audience === 'kid';
}

/**
 * A skill a parent wrote: instructions attached to one of their own chats (`skillId` on the chat),
 * sent with its calls after what the parent wrote for a parent, and only in a parent's own use
 * (`instructionsFor`). A setting: never in a chat's text or a backup.
 */
export interface Skill {
  /** Made by the parent area (`crypto.randomUUID`); what a chat keeps. */
  id: string;
  /** One line, at most `MAX_SKILL_NAME_CHARS`; never empty. */
  name: string;
  /** One line, at most `MAX_SKILL_DESCRIPTION_CHARS`; may be empty. */
  description: string;
  /** The instructions, at most `MAX_SKILL_BODY_CHARS`; never empty. */
  body: string;
  /**
   * The addresses of a parent's own tool servers the skill uses: in the tools mode, the call then
   * offers only tools that are on, on these servers (`enabledTools`). Absent or empty = it narrows
   * nothing. An address that is not a parent's server now offers nothing.
   */
  servers?: string[];
}

/**
 * What the parent sets, kept in this browser's localStorage: on the phone only.
 * The API key has its own entry, apart from the settings and from the chats, so
 * that a backup or an export of either never carries it.
 *
 * Anything stored on the phone can be read by someone who holds the unlocked phone;
 * that is why the parent should set a spending limit on the provider's side.
 */
export interface Settings {
  provider: AiProviderId;
  /** The provider's model name behind each mode; empty = that mode is not set up yet. */
  models: Record<ModeId, string>;
  /**
   * The model her attached pictures and documents are sent to; it has to be one that can
   * read pictures. Absent = not set up: she gets no attach button and no file leaves the phone.
   */
  fileModel?: string;
  /**
   * How many pictures the model for files reads in one message, as the provider's list said
   * when the parent chose it (`maxImages`). Absent = not known, which counts as 1. Kept only
   * together with `fileModel`. Written by the parent area from the provider's list.
   */
  fileModelImages?: number;
  /**
   * What the parent wrote for her chats: sent after the built-in child instructions, and only
   * while the app is used by a child. May describe her; a backup that includes it says so.
   */
  systemPrompt: string;
  /**
   * What the parent wrote for a parent's own use: sent only then, and never with a message of
   * hers. Absent = nothing written. The two texts are kept apart: neither stands in for the
   * other when it is empty (`instructionsFor`).
   */
  parentSystemPrompt?: string;
  /** Her name, for the greeting only; never sent to the provider. Personal: a backup that includes it says so. */
  childName: string;
  /** The most messages she can send in a day; null = no limit. */
  dailyLimit: number | null;
  /**
   * A parent uses the app themself: the built-in child instructions are not sent with a chat.
   * Absent = the app is used by a child, which is the default and what anything unreadable means.
   */
  parentUse?: true;
  /**
   * Which of the chosen models the provider's list marks as uncensored. Such a model answers
   * only in a parent's own use: for a child its mode counts as not set up (`modelFor`).
   * Absent = none. Written by the parent area from the provider's list.
   */
  uncensored?: string[];
  /**
   * Which of the chosen models the provider's list tags as supporting end-to-end encryption
   * (`supportsE2EE`). Calls to them are encrypted (src/ai/send.ts). Only the tag counts, never
   * the name: Venice gives TEE and E2EE the same model name. Absent = none. Written by the
   * parent area from the provider's list.
   */
  e2ee?: string[];
  /**
   * Which of the chosen models PayPerQ's list tags `zdr` (`privacyLevel`). Their chat calls ask
   * for zero data retention (`provider: { zdr: true }`, packages/llm-providers/src/providers.ts). Only the tag
   * counts, never the name. Absent = none. Written by the parent area from the provider's list.
   */
  zdr?: string[];
  /**
   * Which of the chosen models the provider's list tags as able to call tools
   * (`supportsFunctionCalling`): only they get tools (`toolsFor`). Absent = none. Written by
   * the parent area from the provider's list.
   */
  functionCalling?: string[];
  /** The tool servers the parent added, at most `MAX_TOOL_SERVERS`. Absent = none. */
  toolServers?: ToolServer[];
  /** The skills a parent wrote, at most `MAX_SKILLS`. Absent = none. */
  skills?: Skill[];
  /**
   * A new parent's own chat starts with memory on (`memory` on the chat): a parent's own notes go
   * with its calls. Absent = off. An incognito chat always starts with it off.
   */
  memoryDefault?: true;
  /**
   * The modes whose calls, while a child uses the app, carry her memory notes (src/core/memory.ts):
   * only chat, maths and tools, never search or drawing. Absent = none.
   */
  kidMemoryModes?: MemoryMode[];
}

export const DEFAULT_SETTINGS: Settings = {
  provider: 'venice',
  models: { chat: '', search: '', math: '', draw: '', tools: '' },
  systemPrompt: '',
  childName: '',
  dailyLimit: null,
};

export const SETTINGS_KEY = 'kid-llm.settings.v1';
export const apiKeyEntry = (provider: AiProviderId) => `kid-llm.key.${provider}`;

export const MAX_SYSTEM_PROMPT_CHARS = 4_000;
export const MAX_NAME_CHARS = 30;
export const MAX_MODEL_CHARS = 200;
export const MAX_DAILY_LIMIT = 1_000;
export const MAX_SKILLS = 20;
export { MAX_SKILL_NAME_CHARS };
export const MAX_SKILL_DESCRIPTION_CHARS = 120;
/** A skill's instructions, counted apart from the system prompt: the owner chose no cap for the two together. */
export const MAX_SKILL_BODY_CHARS = 4_000;

type KeyValue = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const text = (value: unknown, max: number): string => (typeof value === 'string' ? cut(value, max) : '');

/**
 * Makes settings out of whatever was stored (or imported): unknown fields are dropped,
 * wrong types fall back to the defaults, long texts are cut. Never throws.
 */
export function sanitizeSettings(raw: unknown): Settings {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rawModels = (value.models && typeof value.models === 'object' ? value.models : {}) as Record<string, unknown>;
  const models = { ...DEFAULT_SETTINGS.models };
  for (const mode of MODES) models[mode.id] = text(rawModels[mode.id], MAX_MODEL_CHARS).trim();
  const limit = value.dailyLimit;
  const fileModel = text(value.fileModel, MAX_MODEL_CHARS).trim();
  // Only marks for models that are chosen are kept, each once.
  const chosen = new Set([...Object.values(models), fileModel].filter((model) => model !== ''));
  const marks = (list: unknown): string[] => (Array.isArray(list) ? list.map((model) => text(model, MAX_MODEL_CHARS).trim()) : []);
  const marked = marks(value.uncensored);
  const uncensored = [...chosen].filter((model) => marked.includes(model));
  const encrypting = marks(value.e2ee);
  const e2ee = [...chosen].filter((model) => encrypting.includes(model));
  const retaining = marks(value.zdr);
  const zdr = [...chosen].filter((model) => retaining.includes(model));
  const calling = marks(value.functionCalling);
  const functionCalling = [...chosen].filter((model) => calling.includes(model));
  const toolServers = sanitizeToolServers(value.toolServers);
  const skills = sanitizeSkills(value.skills);
  const images = value.fileModelImages;
  const fileModelImages = fileModel && typeof images === 'number' && Number.isInteger(images) && images >= 1 ? Math.min(images, MAX_LISTED_IMAGES) : undefined;
  // Read from its own field only: what was written for her is never taken for a parent's, or the other way round.
  const parentSystemPrompt = text(value.parentSystemPrompt, MAX_SYSTEM_PROMPT_CHARS);
  // Only the modes that may carry notes, each once, in their own order.
  const kidMemoryModes = Array.isArray(value.kidMemoryModes) ? MEMORY_MODES_ORDER.filter((mode) => (value.kidMemoryModes as unknown[]).includes(mode)) : [];
  return {
    provider: typeof value.provider === 'string' && Object.hasOwn(AI_PROVIDERS, value.provider) ? (value.provider as AiProviderId) : DEFAULT_SETTINGS.provider,
    models,
    ...(fileModel ? { fileModel } : {}),
    ...(fileModelImages !== undefined ? { fileModelImages } : {}),
    systemPrompt: text(value.systemPrompt, MAX_SYSTEM_PROMPT_CHARS),
    ...(parentSystemPrompt.trim() !== '' ? { parentSystemPrompt } : {}),
    childName: text(value.childName, MAX_NAME_CHARS).trim(),
    dailyLimit: typeof limit === 'number' && Number.isInteger(limit) && limit >= 1 ? Math.min(limit, MAX_DAILY_LIMIT) : null,
    // Only the exact value a parent's untick saves; anything else is a child's phone.
    ...(value.parentUse === true ? { parentUse: true as const } : {}),
    ...(uncensored.length > 0 ? { uncensored } : {}),
    ...(e2ee.length > 0 ? { e2ee } : {}),
    ...(zdr.length > 0 ? { zdr } : {}),
    ...(functionCalling.length > 0 ? { functionCalling } : {}),
    ...(toolServers.length > 0 ? { toolServers } : {}),
    ...(skills.length > 0 ? { skills } : {}),
    ...(value.memoryDefault === true ? { memoryDefault: true as const } : {}),
    ...(kidMemoryModes.length > 0 ? { kidMemoryModes } : {}),
  };
}

const MEMORY_MODES_ORDER: readonly MemoryMode[] = ['chat', 'math', 'tools'];

/** Skills as they may be used: each id once and as the parent area makes it, with a name and instructions, texts cut. */
function sanitizeSkills(raw: unknown): Skill[] {
  const skills: Skill[] = [];
  for (const entry of Array.isArray(raw) ? raw : []) {
    if (skills.length >= MAX_SKILLS) break;
    if (!entry || typeof entry !== 'object') continue;
    const value = entry as Record<string, unknown>;
    if (!isSkillId(value.id) || skills.some((skill) => skill.id === value.id)) continue;
    const name = skillNameOf(value.name);
    const body = text(value.body, MAX_SKILL_BODY_CHARS);
    if (name === '' || body.trim() === '') continue;
    const description = typeof value.description === 'string' ? cut(value.description.replace(/\s+/g, ' ').trim(), MAX_SKILL_DESCRIPTION_CHARS).trim() : '';
    const servers: string[] = [];
    for (const address of Array.isArray(value.servers) ? value.servers : []) {
      const url = toolServerUrl(address, TOOLS_DOMAIN);
      if (url && !servers.includes(url) && servers.length < MAX_TOOL_SERVERS) servers.push(url);
    }
    skills.push({ id: value.id, name, description, body, ...(servers.length > 0 ? { servers } : {}) });
  }
  return skills;
}

/** A token as it may be sent in a header: printable ASCII only, of a sane length; '' otherwise. */
function cleanToken(value: unknown): string {
  const token = typeof value === 'string' ? value.trim() : '';
  return token.length <= MAX_TOKEN_CHARS && /^[\x21-\x7e]+$/.test(token) ? token : '';
}

/** Tool servers as they may be used: each address on the tools domain and once, tools cleaned, only listed tools on. */
function sanitizeToolServers(raw: unknown): ToolServer[] {
  const servers: ToolServer[] = [];
  for (const entry of Array.isArray(raw) ? raw : []) {
    if (servers.length >= MAX_TOOL_SERVERS) break;
    if (!entry || typeof entry !== 'object') continue;
    const value = entry as Record<string, unknown>;
    const url = toolServerUrl(value.url, TOOLS_DOMAIN);
    if (!url || servers.some((server) => server.url === url)) continue;
    const tools = sanitizeTools(value.tools);
    const names = new Set(tools.map((tool) => tool.name));
    const on = Array.isArray(value.on) ? [...new Set(value.on.filter((name): name is string => typeof name === 'string' && names.has(name)))] : [];
    const token = cleanToken(value.token);
    // Only the two exact marks are kept; anything else is no mark, which counts as a parent's own.
    const audience = value.audience === 'kid' || value.audience === 'parent' ? value.audience : undefined;
    servers.push({ url, ...(token ? { token } : {}), tools, on, ...(audience ? { audience } : {}) });
  }
  return servers;
}

/** The saved settings, or the defaults when there are none or they can't be read. */
export function loadSettings(storage: KeyValue = localStorage): Settings {
  try {
    const saved = storage.getItem(SETTINGS_KEY);
    return saved ? sanitizeSettings(JSON.parse(saved)) : { ...DEFAULT_SETTINGS, models: { ...DEFAULT_SETTINGS.models } };
  } catch {
    return { ...DEFAULT_SETTINGS, models: { ...DEFAULT_SETTINGS.models } };
  }
}

/** Saves the settings. Returns false when the browser refused (storage off or full). */
export function saveSettings(settings: Settings, storage: KeyValue = localStorage): boolean {
  try {
    storage.setItem(SETTINGS_KEY, JSON.stringify(sanitizeSettings(settings)));
    return true;
  } catch {
    return false;
  }
}

/** The parent's key for a provider; empty when none is saved. */
export function loadApiKey(provider: AiProviderId, storage: KeyValue = localStorage): string {
  try {
    return storage.getItem(apiKeyEntry(provider))?.trim() ?? '';
  } catch {
    return '';
  }
}

/** Saves the key, or removes it when it is empty. Returns false when the browser refused. */
export function saveApiKey(provider: AiProviderId, apiKey: string, storage: KeyValue = localStorage): boolean {
  try {
    const key = apiKey.trim();
    if (key) storage.setItem(apiKeyEntry(provider), key);
    else storage.removeItem(apiKeyEntry(provider));
    return true;
  } catch {
    return false;
  }
}

/**
 * An uncensored model: the provider's list marked it so when the parent chose it, or its
 * name says so (a name typed by hand has no mark).
 */
export function isUncensored(model: string, settings: Settings): boolean {
  return model !== '' && (looksUncensored(model) || (settings.uncensored ?? []).includes(model));
}

/** The provider's list tagged this chosen model as supporting end-to-end encryption, so its calls are encrypted. */
export function isE2ee(model: string, settings: Settings): boolean {
  return model !== '' && (settings.e2ee ?? []).includes(model);
}

/** PayPerQ's list tagged this chosen model `zdr`, so its chat calls ask for zero data retention. */
export function isZdr(model: string, settings: Settings): boolean {
  // The tag is PayPerQ's, and only its calls take the flag.
  return settings.provider === 'payperq' && model !== '' && (settings.zdr ?? []).includes(model);
}

/** The provider's list tagged this chosen model as able to call tools. */
export function canCallTools(model: string, settings: Settings): boolean {
  return model !== '' && (settings.functionCalling ?? []).includes(model);
}

/**
 * The tools a call to `model` may offer, as `enabledTools` gives them for whom the call is for.
 * None when the model can't call tools.
 */
export function toolsFor(model: string, settings: Settings, audience: ToolAudience, onlyServers?: readonly string[]): EnabledTool[] {
  return canCallTools(model, settings) ? enabledTools(settings, audience, onlyServers) : [];
}

/**
 * The tools the parent turned on that a call for `audience` may offer, whatever the model (a
 * parent's pick takes its ability to call tools from the provider's list saved with the pick):
 * for her (`kid`: her use, and her chats in a parent's own use) only those on servers marked hers;
 * for a parent's own chat in a parent's own use (`parent`), those on servers of either mark. A
 * skill's servers (`onlyServers`, not empty) narrow a parent's call to those of a parent's own
 * servers; an address that is not one offers nothing. Each with its server and token, each name
 * once (the first server wins), at most `MAX_TOOLS_OFFERED` and `MAX_TOOLS_OFFERED_CHARS` of
 * definitions, in the order of the servers.
 */
export function enabledTools(settings: Settings, audience: ToolAudience, onlyServers?: readonly string[]): EnabledTool[] {
  const narrowed = audience === 'parent' && onlyServers !== undefined && onlyServers.length > 0;
  const servers = (settings.toolServers ?? []).filter((server) =>
    audience === 'kid' ? isKidServer(server) : !narrowed || (!isKidServer(server) && onlyServers.includes(server.url)),
  );
  const tools: EnabledTool[] = [];
  let size = 0;
  for (const server of servers) {
    for (const spec of server.tools) {
      if (!server.on.includes(spec.name) || tools.some((tool) => tool.spec.name === spec.name)) continue;
      const length = JSON.stringify(spec).length;
      if (tools.length >= MAX_TOOLS_OFFERED || size + length > MAX_TOOLS_OFFERED_CHARS) return tools;
      size += length;
      tools.push({ server: server.url, token: server.token ?? '', spec });
    }
  }
  return tools;
}

/**
 * A model as it may be called now: an uncensored one only in a parent's own use, otherwise none;
 * a router (`auto`) never, since the model that answers can't be known; one that always searches
 * only in search mode, so what is written elsewhere never reaches a search engine. A name that
 * isn't a model's call name (printable ASCII, no spaces, `isModelId`) is never called: a name
 * typed by hand is only trimmed when saved, and an invisible character could hide a router.
 */
function allowed(model: string, settings: Settings, forSearch: boolean): string {
  if (!isModelId(model) || isRouterModel(model) || (!forSearch && alwaysSearches(model))) return '';
  // PayPerQ drops ZDR for Claude Opus 4.8 with web search, and such a call is refused (packages/llm-providers/src/providers.ts):
  // the search mode counts as not set up, so she sees that instead of a failed answer.
  if (forSearch && isZdr(model, settings) && mayBeOpus48(model)) return '';
  return settings.parentUse !== true && isUncensored(model, settings) ? '' : model;
}

/**
 * The model to call for a mode; empty when none is set, and also when the one that is set is
 * uncensored and the app is used by a child. Every call takes its model from here or from
 * `fileModelFor`, so an uncensored model can't answer her.
 */
export function modelFor(mode: ModeId, settings: Settings): string {
  // A provider whose pictures can't be checked never draws for her, nor for a parent.
  if (mode === 'draw' && !canDraw(settings.provider)) return '';
  return allowed(settings.models[mode], settings, mode === 'search');
}

/** The model her attached files go to, under the same rule as `modelFor`; empty = no attaching. */
export function fileModelFor(settings: Settings): string {
  return allowed(settings.fileModel ?? '', settings, false);
}

/**
 * The most pictures she can attach to one message: what the model for files reads, as saved
 * with its choice, and never more than `MAX_PICTURES`. 1 when that is not known.
 */
export function pictureLimitFor(settings: Settings): number {
  return Math.min(MAX_PICTURES, settings.fileModelImages ?? 1);
}

/** The written instructions of a chat call, as `sendChat` takes them (src/ai/send.ts). */
export type Instructions = { systemPrompt: string } | { kidUse: false; systemPrompt: ''; parentSystemPrompt: string; skillPrompt?: string };

/**
 * The skill attached to a chat, as the settings hold it now: only in a parent's own use and on a
 * parent's own chat, and only while the settings still hold its id. Otherwise none, whatever the
 * chat holds.
 */
export function skillFor(settings: Settings, chat: Pick<Chat, 'parentUse' | 'skillId'>): Skill | undefined {
  if (settings.parentUse !== true || chat.parentUse !== true || !isSkillId(chat.skillId)) return undefined;
  return (Array.isArray(settings.skills) ? settings.skills : []).find((skill) => skill.id === chat.skillId);
}

/**
 * What the parent wrote, for whoever holds the app now and the chat the call is for. Every chat
 * call takes its written instructions from here, so the texts can't be mixed: for a child, only
 * what was written for her; in a parent's own use (saved as exactly `true`), only what was written
 * for a parent, with the skill attached to the chat when it is a parent's own (`skillFor`),
 * together with the mark that leaves the child baseline out. An empty text is sent as empty: the
 * other one never fills in for it.
 */
export function instructionsFor(settings: Settings, chat: Pick<Chat, 'parentUse' | 'skillId'>): Instructions {
  if (settings.parentUse !== true) return { systemPrompt: typeof settings.systemPrompt === 'string' ? settings.systemPrompt : '' };
  const skill = skillFor(settings, chat);
  return {
    kidUse: false,
    systemPrompt: '',
    parentSystemPrompt: typeof settings.parentSystemPrompt === 'string' ? settings.parentSystemPrompt : '',
    ...(skill && typeof skill.body === 'string' ? { skillPrompt: skill.body } : {}),
  };
}

/** The memory notes a chat call carries, as `sendChat` takes them (src/ai/send.ts). */
export type MemoryFor = { kidMemory?: string[]; parentMemory?: string[] };

/**
 * The memory notes a call in `mode` carries, for whoever holds the app now and the chat the call
 * is for. Only in chat, maths and tools, never search or drawing. While a child uses the app, her
 * notes, in the modes the parent area ticked. In a parent's own use, a parent's own notes, and only
 * on a parent's own chat whose memory is on; her chats opened then carry none (their call goes with
 * a parent's instructions, and her notes are hers). `sendChat` picks again by the same switch, and
 * drops the notes from a call that searches.
 */
export function memoryFor(mode: ModeId, settings: Settings, chat: Pick<Chat, 'parentUse' | 'memory'>, notes: MemoryNotes): MemoryFor {
  if (!isMemoryMode(mode)) return {};
  if (settings.parentUse !== true) {
    const on = Array.isArray(settings.kidMemoryModes) && settings.kidMemoryModes.includes(mode);
    return on && notes.kid.length > 0 ? { kidMemory: notes.kid.map((note) => note.text) } : {};
  }
  return chat.parentUse === true && chat.memory === true && notes.parent.length > 0 ? { parentMemory: notes.parent.map((note) => note.text) } : {};
}

/**
 * Which of a parent's own chat's picks answers a mode: the text pick (`pick`) answers the text
 * modes, the drawing pick (`drawPick`) drawing, and the tools pick (`toolsPick`) the tools mode.
 */
export function pickGroupOf(mode: ModeId): 'text' | 'draw' | 'tools' {
  return mode === 'draw' ? 'draw' : mode === 'tools' ? 'tools' : 'text';
}

/** Everything a call in a mode goes with, for one chat: whose provider and key, which model, and whether it searches. */
export interface Call {
  provider: AiProviderId;
  /** Empty = the mode is not set up (or the pick can't be used). */
  model: string;
  /** Where attached files go; empty = no attaching. */
  fileModel: string;
  /** The most pictures one message may carry. */
  pictureLimit: number;
  /** Web search for this call: `off`, `auto` (the model decides; Venice only), or `on`. */
  search: SearchChoice;
  /** The provider's list tagged the model as E2EE (Venice only): its chat calls are encrypted when nothing else rules it out. */
  e2ee: boolean;
  /** PayPerQ's list tagged the model `zdr`: its calls ask for zero data retention. */
  zdr: boolean;
  /** The model came from the chat's pick, not from the parent area's mode mapping. */
  picked: boolean;
  /**
   * The tools the call offers: in the tools mode, those the parent turned on, for a model that can
   * call them; empty in every other mode.
   */
  tools: EnabledTool[];
}

/**
 * The call a message in `mode` makes, for the chat it is written in. Every call takes its
 * provider and model from here, so this is the one place a parent's picks (`pick`, `drawPick` and
 * `toolsPick` on the chat, src/core/chat.ts) can take effect. They do only when the app is in a parent's own
 * use and the chat is a parent's own: her chats, and every call while a child uses the app, go
 * exactly as `modelFor` / `fileModelFor` say, whatever a stored chat holds. Both are read again for
 * every call (send, "try again", the re-ask after a cut answer), so a phone handed back to her
 * never sends with a pick.
 *
 * The text pick answers the text modes, with its search choice. The tools pick answers the tools
 * mode, always without search, files or E2EE, and only with the tools the parent turned on (the
 * provider's list said its model can call tools, or it is no tools pick). The drawing pick answers drawing, only from a
 * provider whose pictures can be checked (`canDraw`); the picture call keeps safe mode and the
 * child-safety line whatever model it goes to (packages/llm-providers/src/providers.ts, src/ai/send.ts).
 *
 * A picked model still goes through the rules that don't depend on who is using the app: a router
 * is never called, and a model that searches on every call is used only while search is on or
 * left to the model (so a parent's "off" means off). An uncensored model may answer, since only
 * a parent's own use gets here.
 */
export function callFor(mode: ModeId, settings: Settings, chat: Pick<Chat, 'parentUse' | 'pick' | 'drawPick' | 'toolsPick' | 'skillId'>): Call {
  const group = pickGroupOf(mode);
  const parentChat = settings.parentUse === true && chat.parentUse === true;
  // Whom the tools mode's tools are for: a parent's servers only on a parent's own chat in a
  // parent's own use, narrowed to the servers of the chat's skill when it names any.
  const audience: ToolAudience = parentChat ? 'parent' : 'kid';
  const skillServers = parentChat ? skillFor(settings, chat)?.servers : undefined;
  const pick = parentChat && group === 'text' ? chat.pick : undefined;
  const drawPick = parentChat && group === 'draw' ? chat.drawPick : undefined;
  const toolsPick = parentChat && group === 'tools' ? chat.toolsPick : undefined;
  if (drawPick) {
    // Checked again here, not only where a pick is stored (`sanitizeDrawPick`): this is the gate every call goes through.
    const model = canDraw(drawPick.provider) && isModelId(drawPick.model) && !isRouterModel(drawPick.model) ? drawPick.model : '';
    return { provider: drawPick.provider, model, fileModel: '', pictureLimit: 1, search: 'off', e2ee: false, zdr: false, picked: true, tools: [] };
  }
  if (toolsPick) {
    // Checked again here, not only where a pick is stored (`sanitizeToolsPick`): this is the gate every call goes through.
    // Tools never go with a search call, a file or E2EE.
    const model = isModelId(toolsPick.model) && !isRouterModel(toolsPick.model) && !alwaysSearches(toolsPick.model) ? toolsPick.model : '';
    return {
      provider: toolsPick.provider,
      model,
      fileModel: '',
      pictureLimit: 1,
      search: 'off',
      e2ee: false,
      zdr: model !== '' && toolsPick.zdr === true && toolsPick.provider === 'payperq',
      picked: true,
      // By the provider's tag saved with the pick; which tools are on is the parent area's.
      tools: model !== '' && toolsPick.functionCalling === true ? enabledTools(settings, audience, skillServers) : [],
    };
  }
  if (!pick) {
    const model = modelFor(mode, settings);
    return {
      provider: settings.provider,
      model,
      fileModel: fileModelFor(settings),
      pictureLimit: pictureLimitFor(settings),
      search: mode === 'search' ? 'on' : 'off',
      e2ee: isE2ee(model, settings),
      zdr: isZdr(model, settings),
      picked: false,
      tools: mode === 'tools' ? toolsFor(model, settings, audience, skillServers) : [],
    };
  }
  // The search mode searches, whatever the pick says; elsewhere the pick decides, as far as its provider can.
  const chosen: SearchChoice = mode === 'search' ? 'on' : pick.search;
  const search: SearchChoice = chosen === 'auto' && !canSearchAuto(pick.provider) ? 'off' : chosen;
  // Checked again here, not only where a pick is stored (`sanitizePick`): this is the gate every call goes through.
  const usable =
    isModelId(pick.model) &&
    !isRouterModel(pick.model) &&
    (search !== 'off' || !alwaysSearches(pick.model)) &&
    // PayPerQ drops ZDR for Claude Opus 4.8 with web search; such a call is refused, so the pick counts as not set up.
    !(pick.provider === 'payperq' && pick.zdr === true && (search !== 'off' || alwaysSearches(pick.model)) && mayBeOpus48(pick.model));
  const model = usable ? pick.model : '';
  return {
    provider: pick.provider,
    model,
    // Files go to the picked model only when its list said it reads pictures.
    fileModel: model !== '' && pick.vision === true ? model : '',
    pictureLimit: Math.min(MAX_PICTURES, pick.maxImages ?? 1),
    search,
    e2ee: model !== '' && pick.e2ee === true && pick.provider === 'venice',
    zdr: model !== '' && pick.zdr === true && pick.provider === 'payperq',
    picked: true,
    tools: [],
  };
}

/** Why a message in `mode` can't be sent in this chat yet; null when it is ready. `apiKey` is the key of the call's provider. */
export function missingForCall(mode: ModeId, call: Call, apiKey: string): 'key' | 'model' | null {
  if (!apiKey) return 'key';
  if (!call.model) return 'model';
  // The tools mode needs at least one tool the parent turned on that this call may offer
  // (a model that can call tools, a server of the right mark, the skill's servers).
  return mode === 'tools' && call.tools.length === 0 ? 'model' : null;
}

/** Why she can't chat in a mode yet (her tools: servers marked hers only), for the "ask a parent" screen; null when it is ready. */
export function missingFor(mode: ModeId, settings: Settings, apiKey: string): 'key' | 'model' | null {
  if (!apiKey) return 'key';
  const model = modelFor(mode, settings);
  if (!model) return 'model';
  // The tools mode needs a model that can call tools, and at least one tool the parent turned on.
  if (mode === 'tools' && toolsFor(model, settings, 'kid').length === 0) return 'model';
  return null;
}

/**
 * Whether `text` holds a saved key of any provider or a tool server's token, or a piece of one
 * (as `redactSecret` finds them). Only the answer leaves here: the screen never holds a key.
 */
export function textHasSecret(text: string, storage: KeyValue = localStorage): boolean {
  const plain = text.replace(HIDDEN, '');
  const secrets = [
    ...Object.keys(AI_PROVIDERS).map((provider) => loadApiKey(provider as AiProviderId, storage)),
    ...(loadSettings(storage).toolServers ?? []).map((server) => server.token ?? ''),
  ].filter((secret) => secret !== '');
  return secrets.some((secret) => redactSecret(plain, secret) !== plain);
}

/** A key, or settings other than the defaults, are saved on this phone. */
export function hasSetup(storage: KeyValue = localStorage): boolean {
  const fresh = JSON.stringify(sanitizeSettings(DEFAULT_SETTINGS));
  return Object.keys(AI_PROVIDERS).some((provider) => loadApiKey(provider as AiProviderId, storage) !== '') || JSON.stringify(loadSettings(storage)) !== fresh;
}

/** Removes every saved key, the settings and the memory notes. Returns false when the browser refused. */
export function forgetSetup(storage: KeyValue = localStorage): boolean {
  try {
    for (const provider of Object.keys(AI_PROVIDERS)) storage.removeItem(apiKeyEntry(provider as AiProviderId));
    storage.removeItem(SETTINGS_KEY);
    // A parent's last picks of model go with the setup they were made with.
    storage.removeItem(LAST_PICKS_KEY);
    // So do the models starred in the model picker.
    storage.removeItem(STARRED_MODELS_KEY);
    // And the memory notes.
    storage.removeItem(MEMORY_KEY);
    // And the record of tool calls.
    storage.removeItem(TOOL_LOG_KEY);
    return true;
  } catch {
    return false;
  }
}
