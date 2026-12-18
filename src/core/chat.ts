import { AI_PROVIDERS, canDraw, type AiProviderId } from '@castroi/llm-providers';
import { alwaysSearches, isModelId, isRouterModel, MAX_LISTED_IMAGES } from '@castroi/llm-providers';
import { sanitizeReceipt, type PpqReceipt } from '@castroi/llm-providers';
import { IMAGE_TYPES, MAX_IMAGE_BYTES, MAX_TOOL_ARGUMENTS_CHARS, MAX_TOOL_CALLS_PER_REPLY, TOOL_CALL_ID, type ChatMessage, type GeneratedImage, type ImageType, type ToolCall } from '@castroi/llm-providers';
import { sanitizeSources, type Source } from '@castroi/llm-providers';
import { TOOL_LIMIT, TOOL_REFUSED } from '../ai/send';
import { isToolName, MAX_TOOL_RESULT_CHARS } from '@castroi/llm-providers';
import { MODES, type ModeId } from './modes';
import { cut } from './text';
import { canAttachIn, MAX_DOCUMENTS, MAX_PICTURES, sanitizeAttachment, withinLimits, type Attachment } from './attachment';

/** One message as it is kept on the phone. */
export interface StoredMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  /** When it was written, in milliseconds since 1970. */
  at: number;
  /** The mode she was in; shown under an answer, next to the model's name. */
  mode: ModeId;
  /** The model that wrote this answer, by the name it is called with. Absent on her messages and on answers kept before this was. Shown only, never sent. */
  model?: string;
  /**
   * The pictures and documents she attached to this message of hers, in the order she added
   * them: the screen numbers them from 1 in that order, and so does what is sent. Their bytes
   * are kept with the chat, on the phone only. Absent = none (never an empty list).
   */
  attachments?: Attachment[];
  /**
   * How an answer ended, when it didn't end normally:
   * `stopped` she pressed "עצירה" (the text so far is kept); `failed` the call failed.
   */
  state?: 'stopped' | 'failed';
  /** The picture, when this is the answer to a drawing request. Its bytes are kept with the chat, on the phone only. */
  image?: GeneratedImage;
  /** The websites a search answer was drawn from: addresses only, shown under it as links. Never sent to a model. */
  sources?: Source[];
  /**
   * The tools mode: what the model asked of tools before this answer, and what each tool
   * answered, in order. Sent again with later messages of the chat (in the tools mode only,
   * src/ai/send.ts), so a follow-up has them; the names of the tools are shown under the answer.
   */
  toolTurns?: ToolTurn[];
  /**
   * The answer came end-to-end encrypted by Venice's E2EE: the app checked the model's enclave on
   * the phone before the call left (packages/llm-providers/src/providers.ts), and decrypted every piece. Set when
   * that check passed, never guessed afterwards; absent on every other answer and on answers kept
   * before this was. Only chat and maths answers. Shown under the answer ("מוצפן"); never sent.
   */
  e2ee?: true;
  /**
   * The answer came sealed to PayPerQ's enclave (EHBP), after the app checked that enclave on the
   * phone: PayPerQ's other servers couldn't read it, but the enclave forwards it to the model's
   * provider, which does. Kept apart from `e2ee` so the two are never shown as the same thing.
   * Any mode but drawing. Shown under the answer ("מוצפן עד PayPerQ"); never sent.
   */
  ppqSealed?: true;
  /**
   * PayPerQ's routing receipt for this answer, as PayPerQ wrote it (packages/llm-providers/src/ppqReceipt.ts): where
   * PayPerQ says the call went. Unchecked, so PayPerQ's word; shown only to a parent, never sent.
   * In the tools mode, the newest receipt that came during the answer. Never in a backup.
   */
  ppqReceipt?: PpqReceipt;
  /**
   * The provider that wrote this answer, kept only on answers in a parent's own chat, where the
   * parent picks the provider per chat (`pick` on the chat). Shown only, never sent. Absent on her
   * chats, whose provider is the parent area's, and on answers kept before this was. A label only:
   * an imported backup keeps it, so it never decides a call, a key, or whether an answer counts as
   * encrypted or sealed (`e2ee`, `ppqSealed` and `ppqReceipt` are set by the call itself).
   */
  provider?: AiProviderId;
  /**
   * The name of the skill this answer was written with, kept only on answers in a parent's own
   * chat. A label only, shown under the answer: never sent, and an imported chat brings none.
   */
  skillName?: string;
  /**
   * The call that wrote this answer carried memory notes (src/core/memory.ts): set from what
   * `sendChat` sent, never from a switch. A label only, shown under the answer in a parent's own
   * use; never sent, and an imported chat brings none. Not on drawing answers.
   */
  memoryUsed?: true;
}

/** A skill's id, as the parent area makes it (`crypto.randomUUID`) and a chat refers to it. */
const SKILL_ID = /^[A-Za-z0-9-]{1,64}$/;
export const isSkillId = (value: unknown): value is string => typeof value === 'string' && SKILL_ID.test(value);
/** The longest name of a skill, on the chip and under an answer. Its own limit, not the one for her name. */
export const MAX_SKILL_NAME_CHARS = 40;

/** A skill's name as it may be shown: one line, at most `MAX_SKILL_NAME_CHARS`; '' when there is none. */
export function skillNameOf(value: unknown): string {
  return typeof value === 'string' ? cut(value.replace(/\s+/g, ' ').trim(), MAX_SKILL_NAME_CHARS).trim() : '';
}

/**
 * Web search in a parent's own chat: never, when the model decides (Venice only, its
 * `enable_web_search: 'auto'`), or on every message.
 */
export type SearchChoice = 'off' | 'auto' | 'on';
export const SEARCH_CHOICES: readonly SearchChoice[] = ['off', 'auto', 'on'];

/** Whether a provider can let the model decide when to search: only Venice says so in its API. */
export function canSearchAuto(provider: AiProviderId): boolean {
  return provider === 'venice';
}

/**
 * The provider, model and search a parent picked for one of their own chats, with the model's
 * tags as the provider's list gave them when it was picked (never guessed from the name). Only
 * on a chat marked `parentUse`, and read only while the app is in a parent's own use: her chats
 * never carry one, and her mode-to-model mapping in the settings is never touched by it.
 */
export interface ParentPick {
  provider: AiProviderId;
  model: string;
  search: SearchChoice;
  /** The provider marks it as uncensored. */
  uncensored?: true;
  /** Tagged `supportsE2EE`: chat calls without search are encrypted (packages/llm-providers/src/e2ee.ts). Venice only. */
  e2ee?: true;
  /**
   * PayPerQ's list tagged it `zdr`: its calls ask for zero data retention (`provider: { zdr: true }`).
   * PayPerQ only.
   */
  zdr?: true;
  /** Reads pictures: only then can files be attached. */
  vision?: true;
  /** The most pictures it reads in one message, as the list said; only with `vision`. */
  maxImages?: number;
}

/**
 * The provider and image model a parent picked for drawing in one of their own chats. Only a
 * provider whose pictures the app can check (`canDraw`): the picture call keeps safe mode and the
 * child-safety line whatever model it goes to. Like `ParentPick`, only on a chat marked `parentUse`
 * and read only in a parent's own use.
 */
export interface DrawPick {
  provider: AiProviderId;
  model: string;
}

/**
 * The provider and model a parent picked for the tools mode in one of their own chats: a text model
 * the provider's list tagged as able to call tools, never one that searches on every call (tools
 * never go with a search) and never one tagged E2EE (tools never go encrypted, so the tag would
 * promise what the call can't keep). Like `ParentPick`, only on a chat marked `parentUse` and read
 * only in a parent's own use.
 */
export interface ToolsPick {
  provider: AiProviderId;
  model: string;
  /** Tagged `supportsFunctionCalling`: always, or it is no tools pick. */
  functionCalling: true;
  /** The provider marks it as uncensored. */
  uncensored?: true;
  /** PayPerQ's list tagged it `zdr`: its calls ask for zero data retention. PayPerQ only. */
  zdr?: true;
}

/** Modes whose answers can come end-to-end encrypted by Venice: search, drawing and tools never do. */
const E2EE_MODES: readonly ModeId[] = ['chat', 'math'];
/** Modes whose answers can come sealed to PayPerQ's enclave: every mode PayPerQ answers. */
const PPQ_SEALED_MODES: readonly ModeId[] = ['chat', 'math', 'search', 'tools'];

/** One round of tool calls before an answer: the text the model wrote before asking, its calls, and the answer to each (`results[i]` answers `calls[i]`). */
export interface ToolTurn {
  text: string;
  calls: ToolCall[];
  results: string[];
}

/** Rounds of tool calls kept with one answer: the rounds that run, and the one that gets the limit line (src/ai/send.ts). */
export const MAX_TOOL_TURNS = 5;
/** The text a model wrote before asking for tools, as it is kept. */
const MAX_TOOL_TURN_TEXT_CHARS = 16_000;
/** What the tools of one answer may have said all together, as it is kept; more drops them all. */
export const MAX_TOOL_RESULTS_PER_ANSWER = 64_000;
/** Kept in place of a name a model wrote that no tool may have: the call was refused, and the rest of the answer's tool turns stay. */
export const UNKNOWN_TOOL = 'unknown_tool';

/**
 * The rounds of tool calls in what `sendChat` returns (a reply with `toolCalls`, then one `tool`
 * message for each call, in order), as they are kept. Empty when they don't fit that shape.
 */
export function toolTurnsFrom(messages: readonly ChatMessage[] | undefined): ToolTurn[] {
  const turns: ToolTurn[] = [];
  for (const message of messages ?? []) {
    if (message.role === 'assistant' && message.toolCalls && message.toolCalls.length > 0) {
      // A name no tool may have (send.ts refused that call) is kept as UNKNOWN_TOOL, so the other calls' answers are not lost.
      turns.push({ text: message.content, calls: message.toolCalls.map(({ id, name, arguments: args }) => ({ id, name: isToolName(name) ? name : UNKNOWN_TOOL, arguments: args })), results: [] });
    } else if (message.role === 'tool' && turns.length > 0) {
      turns[turns.length - 1].results.push(message.content);
    } else {
      return [];
    }
  }
  return sanitizeToolTurns(turns);
}

/** Tool turns as they are sent again: each round as the reply that asked, then the answer to each call. */
export function toolTurnMessages(turns: readonly ToolTurn[]): ChatMessage[] {
  return turns.flatMap((turn) => [
    { role: 'assistant' as const, content: turn.text, toolCalls: turn.calls },
    ...turn.calls.map((call, index) => ({ role: 'tool' as const, toolCallId: call.id, content: turn.results[index] })),
  ]);
}

/**
 * The tools an answer used, each name once, in the order they were first asked for. A call
 * that was refused (a tool that isn't on, a made-up name) or past the limit never ran, so its
 * name is not among them.
 */
export function toolNames(message: StoredMessage): string[] {
  const ran = (message.toolTurns ?? []).flatMap((turn) => turn.calls.filter((_, index) => turn.results[index] !== TOOL_REFUSED && turn.results[index] !== TOOL_LIMIT).map((call) => call.name));
  return [...new Set(ran.filter((name) => name !== UNKNOWN_TOOL))];
}

/**
 * Stored tool turns as they may be sent again: each round with calls of a usable name, id and
 * size, ids once each, and exactly one answer for each call. Any round that isn't so drops them
 * all: a provider refuses a conversation with a call that has no answer.
 */
function sanitizeToolTurns(raw: unknown): ToolTurn[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_TOOL_TURNS) return [];
  const turns: ToolTurn[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') return [];
    const { text, calls, results } = item as Record<string, unknown>;
    if (typeof text !== 'string' || !Array.isArray(calls) || !Array.isArray(results)) return [];
    if (calls.length === 0 || calls.length > MAX_TOOL_CALLS_PER_REPLY || results.length !== calls.length) return [];
    const ids = new Set<string>();
    const kept: ToolCall[] = [];
    for (const call of calls) {
      if (!call || typeof call !== 'object') return [];
      const { id, name, arguments: args } = call as Record<string, unknown>;
      if (typeof id !== 'string' || !TOOL_CALL_ID.test(id) || ids.has(id) || !isToolName(name)) return [];
      if (typeof args !== 'string' || args.length > MAX_TOOL_ARGUMENTS_CHARS) return [];
      ids.add(id);
      kept.push({ id, name, arguments: args });
    }
    if (!results.every((result): result is string => typeof result === 'string')) return [];
    turns.push({ text: cut(text, MAX_TOOL_TURN_TEXT_CHARS), calls: kept, results: results.map((result) => cut(result, MAX_TOOL_RESULT_CHARS)) });
  }
  // Every answer is kept on the phone and in each backup; tools that said far more than an answer needs are not kept.
  const total = turns.reduce((sum, turn) => sum + turn.results.reduce((all, result) => all + result.length, 0), 0);
  return total > MAX_TOOL_RESULTS_PER_ANSWER ? [] : turns;
}

/** One conversation, kept whole in one record on the phone. */
export interface Chat {
  id: string;
  title: string;
  /** The mode she last used in it. */
  mode: ModeId;
  createdAt: number;
  updatedAt: number;
  messages: StoredMessage[];
  /**
   * The chat was written in a parent's own use, without the child instructions. Absent = hers.
   * Such a chat is in the list and can be opened only while the app is in a parent's own use.
   */
  parentUse?: true;
  /**
   * A parent's own chat only: the provider, model and search picked for its text modes
   * (`ParentPick`). Absent = the parent area's model for the mode.
   */
  pick?: ParentPick;
  /** A parent's own chat only: the image model picked for drawing in it (`DrawPick`). Absent = the parent area's. */
  drawPick?: DrawPick;
  /** A parent's own chat only: the model picked for the tools mode in it (`ToolsPick`). Absent = the parent area's. */
  toolsPick?: ToolsPick;
  /**
   * A parent's own chat only: the id of the skill attached to it (src/storage/settings.ts `Skill`).
   * Only the id: its text is read from the settings at every call (`instructionsFor`), so an id the
   * settings no longer hold means no skill. Never in a backup, never a last pick.
   */
  skillId?: string;
  /**
   * A parent's own chat in incognito: kept in memory only, never written to the phone, so it is in
   * no list of chats and no backup, and is gone once it leaves the screen or the app closes.
   * Never stored (`sanitizeChat` drops it, and the store refuses to write such a chat).
   */
  incognito?: true;
  /**
   * A parent's own chat only: a parent's own memory notes go with its calls in chat and tools
   * (`memoryFor`, src/storage/settings.ts). Absent = off. Never in a backup, and an imported chat
   * brings none.
   */
  memory?: true;
}

/**
 * What the list of chats shows. No messages, but `title` is the start of her first message, so it is hers too.
 * `model` is the model that wrote the chat's newest answer, when that is known.
 */
export type ChatSummary = Pick<Chat, 'id' | 'title' | 'mode' | 'createdAt' | 'updatedAt' | 'parentUse'> & { model?: string };

export const UNTITLED = 'שיחה חדשה';
const TITLE_CHARS = 40;

/** A new chat. `incognito` only with `parentUse`: only a parent's own chat can be incognito. */
export function newChat(mode: ModeId, now: number, id: string = crypto.randomUUID(), parentUse = false, incognito = false): Chat {
  return { id, title: UNTITLED, mode, createdAt: now, updatedAt: now, messages: [], ...(parentUse ? { parentUse: true as const } : {}), ...(parentUse && incognito ? { incognito: true as const } : {}) };
}

/** What the list of chats shows of a chat. */
export function summaryOf({ id, title, mode, createdAt, updatedAt, parentUse, messages }: Chat): ChatSummary {
  let model: string | undefined;
  for (let i = messages.length - 1; i >= 0 && model === undefined; i--) model = messages[i].model;
  return { id, title, mode, createdAt, updatedAt, ...(parentUse === true ? { parentUse: true as const } : {}), ...(model ? { model } : {}) };
}

/** A chat's name in the list: the start of her first message, on one line. */
export function titleFrom(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  if (!line) return UNTITLED;
  return line.length > TITLE_CHARS ? `${cut(line, TITLE_CHARS).trimEnd()}…` : line;
}

/** Adds a message; the chat is named after her first one with words (one of files alone has none). Returns a new chat, the old one is untouched. */
export function withMessage(chat: Chat, message: StoredMessage): Chat {
  const worded = (m: StoredMessage) => m.role === 'user' && m.text.trim() !== '';
  const first = worded(message) && !chat.messages.some(worded);
  return {
    ...chat,
    title: first && chat.title === UNTITLED ? titleFrom(message.text) : chat.title,
    mode: message.mode,
    updatedAt: Math.max(chat.updatedAt, message.at),
    messages: [...chat.messages, message],
  };
}

/** Replaces the message with the same id (an answer while it is being written). */
export function withUpdatedMessage(chat: Chat, message: StoredMessage): Chat {
  return { ...chat, updatedAt: Math.max(chat.updatedAt, message.at), messages: chat.messages.map((m) => (m.id === message.id ? message : m)) };
}

/** The longest message she can send; the input box stops there, and so does every call. */
export const MAX_MESSAGE_CHARS = 4_000;

/**
 * The most text sent in one call. The provider keeps nothing between calls, so every
 * call resends the conversation; this bounds what a long chat costs and keeps it inside
 * a model's limit. Counted in characters (about 4 per token in English, fewer in Hebrew).
 */
export const MAX_CONTEXT_CHARS = 24_000;

/**
 * The conversation as it is sent to the provider: oldest first, ending with her newest
 * message. Left out: answers that failed, empty messages, anything that is not hers or an
 * answer (a stored record can't add instructions of its own), and everything from drawing
 * mode. Messages in a row from the same side are joined, because some models refuse two
 * in a row. When the
 * conversation is longer than `maxChars`, the oldest messages are dropped; her newest
 * always goes, cut to `maxChars`. Empty when there is nothing of hers to answer.
 *
 * Of the files she attached, only those of her newest message with files go again, with the
 * message they were attached to: the provider keeps no file between calls, and resending every
 * old picture with every message would cost far more than it helps. Each goes with its number
 * in that message (from 1, as the screen shows it), so "קובץ 2" means the same file to her and
 * to the model. Files the provider refused don't go again, and pictures past `maxPictures`
 * (what the model for files reads now) stay on the phone.
 */
export function toProviderMessages(messages: readonly StoredMessage[], maxChars: number = MAX_CONTEXT_CHARS, maxPictures: number = MAX_PICTURES): ChatMessage[] {
  // Drawing requests and their pictures are not part of the talk: a picture can't be sent
  // as text, and its request alone would look like a question nobody answered.
  const known = messages.filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string' && m.mode !== 'draw');
  // An answer that failed or has no text yet is no answer: the question before it still waits.
  const real = known.filter((m) => m.role === 'user' || (m.text.trim() !== '' && m.state !== 'failed'));
  // Only a conversation that ends with a message of hers has something to answer; a
  // question that already got its answer (also one she stopped) is never sent again on its own.
  const newest = real[real.length - 1];
  if (!newest || newest.role !== 'user' || !hasContent(newest)) return [];
  // Files alone whose files can't go any more (refused, trimmed, or past the limit) leave nothing to ask about.
  if (newest.text.trim() === '' && filesToSend(newest.attachments ?? [], maxPictures).length === 0) return [];
  const usable = real.filter(hasContent);

  const kept: ChatMessage[] = [];
  let used = 0;
  let filesTaken = false;
  for (let i = usable.length - 1; i >= 0; i--) {
    const { role, attachments } = usable[i];
    const content = usable[i].text.trim() === '' ? FILES_ONLY : cut(usable[i].text, maxChars);
    if (kept.length > 0 && used + content.length > maxChars) break;
    // An answer's tool turns go before it while they fit; when they don't, the answer goes without them.
    let turns = role === 'assistant' ? toolTurnMessages(usable[i].toolTurns ?? []) : [];
    const turnChars = turns.reduce((sum, turn) => sum + turn.content.length + (turn.toolCalls ?? []).reduce((args, call) => args + call.arguments.length, 0), 0);
    if (used + content.length + turnChars > maxChars) turns = [];
    used += content.length + (turns.length > 0 ? turnChars : 0);
    // Walking from the newest: the first files met are the newest ones, and the only ones that may go.
    // Her names for the files stay on the phone.
    const newest = !filesTaken && role === 'user' && attachments !== undefined && attachments.length > 0;
    if (newest) filesTaken = true;
    const files = newest ? filesToSend(attachments, maxPictures) : [];
    const withFiles = files.length > 0 ? { files } : {};
    // Joined only as plain text: a reply that asked for tools, or an answer that has tool turns, stays whole.
    if (turns.length === 0 && kept[0]?.role === role && !kept[0].toolCalls) kept[0] = { ...kept[0], content: `${content}\n\n${kept[0].content}`, ...withFiles };
    else kept.unshift(...turns, { role, content, ...withFiles });
  }
  // A conversation can't open with an answer (or a tool's answer) whose question was dropped.
  while (kept.length > 1 && kept[0].role !== 'user') kept.shift();
  return kept;
}

/** What is sent for a message of hers that is files alone: the model is told, not left with an empty turn. */
export const FILES_ONLY = '(No text, only files.)';

/** Whether her newest message is files alone, with no text: such a message needs a call that carries its files. */
export function endsWithFilesAlone(messages: readonly StoredMessage[]): boolean {
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === 'user') return messages[i].text.trim() === '';
  return false;
}

/** A message with something to send: text, or (hers) files with no text. */
function hasContent(message: StoredMessage): boolean {
  return message.text.trim() !== '' || (message.role === 'user' && (message.attachments?.length ?? 0) > 0);
}

/** The files of one message as they are sent: numbered as on the screen, without refused ones or pictures past the limit. */
function filesToSend(attachments: readonly Attachment[], maxPictures: number): NonNullable<ChatMessage['files']> {
  const files: NonNullable<ChatMessage['files']> = [];
  let pictures = 0;
  attachments.forEach((attachment, index) => {
    // A file the provider refused, or one only a small copy or a note is left of, doesn't go.
    if (attachment.refused || attachment.trimmed) return;
    if (attachment.kind === 'image' && ++pictures > maxPictures) return;
    files.push({ kind: attachment.kind, bytes: attachment.bytes, number: index + 1 });
  });
  return files;
}

/** Marks the files of her newest message with files as refused by the provider, so they are not sent again (see `Attachment.refused`). */
export function withNewestFilesRefused(messages: readonly StoredMessage[]): StoredMessage[] {
  let index = messages.length - 1;
  while (index >= 0 && !(messages[index].role === 'user' && messages[index].attachments)) index--;
  return messages.map((message, i) =>
    i === index && message.attachments ? { ...message, attachments: message.attachments.map((attachment) => ({ ...attachment, refused: true as const })) } : message,
  );
}

/**
 * Stored files as they may be used: a list (or, from before there could be more than one, a
 * single file), each checked, as many as one message can hold. Empty when there are none.
 */
function sanitizeAttachments(list: unknown, single: unknown): Attachment[] {
  // Only the start of a list far longer than a message can hold is looked at.
  const raw = Array.isArray(list) ? list.slice(0, 4 * (MAX_PICTURES + MAX_DOCUMENTS)) : single !== undefined ? [single] : [];
  const usable = raw.map(sanitizeAttachment).filter((attachment): attachment is Attachment => attachment !== null);
  return withinLimits(usable, MAX_PICTURES);
}

/** A stored picture as it may be shown: one of the known picture types, with bytes of a sane size. Otherwise null. */
function sanitizeImage(raw: unknown): GeneratedImage | null {
  if (!raw || typeof raw !== 'object') return null;
  const { type, bytes } = raw as Record<string, unknown>;
  if (typeof type !== 'string' || !(IMAGE_TYPES as readonly string[]).includes(type)) return null;
  if (!(bytes instanceof ArrayBuffer) || bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_BYTES) return null;
  return { type: type as ImageType, bytes };
}

const MODE_IDS: readonly string[] = MODES.map((m) => m.id);
const isMode = (value: unknown): value is ModeId => typeof value === 'string' && MODE_IDS.includes(value);
const isProvider = (value: unknown): value is AiProviderId => typeof value === 'string' && Object.hasOwn(AI_PROVIDERS, value);
const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/**
 * A chat as it may be used, made from whatever was stored or imported: unknown fields
 * are dropped (an `apiKey` can't ride along), messages that aren't hers or an answer are
 * dropped, wrong types fall back. null when it isn't a chat at all. Never throws.
 */
export function sanitizeChat(raw: unknown): Chat | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.id !== 'string' || !value.id || !isTime(value.createdAt)) return null;
  const mode = isMode(value.mode) ? value.mode : 'chat';
  const pick = sanitizePick(value.pick);
  const drawPick = sanitizeDrawPick(value.drawPick);
  const toolsPick = sanitizeToolsPick(value.toolsPick);
  const messages: StoredMessage[] = [];
  for (const item of Array.isArray(value.messages) ? value.messages : []) {
    if (!item || typeof item !== 'object') continue;
    const m = item as Record<string, unknown>;
    if ((m.role !== 'user' && m.role !== 'assistant') || typeof m.id !== 'string' || typeof m.text !== 'string') continue;
    const message: StoredMessage = { id: m.id, role: m.role, text: m.text, at: isTime(m.at) ? m.at : value.createdAt, mode: isMode(m.mode) ? m.mode : mode };
    // Files are hers only, and only in the modes where she can attach them.
    const attachments = sanitizeAttachments(m.attachments, m.attachment);
    if (attachments.length > 0 && m.role === 'user' && canAttachIn(message.mode)) message.attachments = attachments;
    if (m.state === 'stopped' || m.state === 'failed') message.state = m.state;
    // Shown on the screen, so checked like anything stored: an answer's only, and only what a model's name looks like.
    if (m.role === 'assistant' && isModelId(m.model)) message.model = m.model;
    const image = sanitizeImage(m.image);
    if (image && m.role === 'assistant') message.image = image;
    // Checked again like anything stored: only https addresses, and only on a search answer (in a
    // parent's own chat, any text mode, since the parent's pick can search there too).
    const sources = sanitizeSources(m.sources);
    const searchable = message.mode === 'search' || (value.parentUse === true && (message.mode === 'chat' || message.mode === 'math'));
    if (sources.length > 0 && m.role === 'assistant' && searchable) message.sources = sources;
    // Checked again like anything stored, and only on an answer in the tools mode.
    const toolTurns = m.role === 'assistant' && message.mode === 'tools' ? sanitizeToolTurns(m.toolTurns) : [];
    if (toolTurns.length > 0) message.toolTurns = toolTurns;
    // Only the exact mark, on an answer in a mode that can be encrypted.
    if (m.e2ee === true && m.role === 'assistant' && E2EE_MODES.includes(message.mode)) message.e2ee = true;
    if (m.ppqSealed === true && m.role === 'assistant' && PPQ_SEALED_MODES.includes(message.mode)) message.ppqSealed = true;
    const receipt = m.role === 'assistant' ? sanitizeReceipt(m.ppqReceipt) : null;
    if (receipt) message.ppqReceipt = receipt;
    // Only on an answer of a parent's own chat, and only a provider the app knows.
    if (m.role === 'assistant' && value.parentUse === true && isProvider(m.provider)) message.provider = m.provider;
    // A skill is a parent's: its name only on an answer of a parent's own chat.
    const skillName = m.role === 'assistant' && value.parentUse === true ? skillNameOf(m.skillName) : '';
    if (skillName) message.skillName = skillName;
    // Only the exact mark, on an answer in a mode whose calls may carry notes.
    if (m.memoryUsed === true && m.role === 'assistant' && message.mode !== 'draw' && message.mode !== 'search') message.memoryUsed = true;
    messages.push(message);
  }
  return {
    id: value.id,
    title: typeof value.title === 'string' && value.title.trim() ? titleFrom(value.title) : UNTITLED,
    mode,
    createdAt: value.createdAt,
    updatedAt: isTime(value.updatedAt) ? value.updatedAt : value.createdAt,
    messages,
    // Only the exact mark a parent's own chat is saved with; anything else is one of her chats.
    ...(value.parentUse === true ? { parentUse: true as const } : {}),
    // A pick is a parent's: one of her chats never keeps one, whatever was stored.
    ...(value.parentUse === true && pick ? { pick } : {}),
    ...(value.parentUse === true && drawPick ? { drawPick } : {}),
    ...(value.parentUse === true && toolsPick ? { toolsPick } : {}),
    ...(value.parentUse === true && isSkillId(value.skillId) ? { skillId: value.skillId } : {}),
    // A parent's own notes go only with a parent's own chat: one of hers never keeps the switch.
    ...(value.parentUse === true && value.memory === true ? { memory: true as const } : {}),
  };
}

/**
 * A stored tools pick as it may be used: a provider the app knows, a model name that looks like
 * one, is not a router and doesn't search on every call, the exact mark that it can call tools, and
 * no E2EE tag. Otherwise null, and the tools mode falls back to the parent area's model. Never throws.
 */
export function sanitizeToolsPick(raw: unknown): ToolsPick | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (!isProvider(value.provider) || !isModelId(value.model) || isRouterModel(value.model) || alwaysSearches(value.model)) return null;
  if (value.functionCalling !== true || value.e2ee === true) return null;
  return {
    provider: value.provider,
    model: value.model,
    functionCalling: true,
    ...(value.uncensored === true ? { uncensored: true as const } : {}),
    ...(value.zdr === true && value.provider === 'payperq' ? { zdr: true as const } : {}),
  };
}

/**
 * A stored drawing pick as it may be used: a provider whose pictures the app can check
 * (`canDraw`), and a model name that looks like one and is not a router. Otherwise null, and
 * drawing falls back to the parent area's model. Never throws.
 */
export function sanitizeDrawPick(raw: unknown): DrawPick | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (!isProvider(value.provider) || !canDraw(value.provider) || !isModelId(value.model) || isRouterModel(value.model)) return null;
  return { provider: value.provider, model: value.model };
}

/**
 * A stored pick as it may be used: a provider the app knows, a model name that looks like one
 * and is not a router (the model that answers a router can't be known), a search choice the
 * provider takes, and tags only as the exact marks. Otherwise null, and the chat falls back to
 * the parent area's model. Never throws.
 */
export function sanitizePick(raw: unknown): ParentPick | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (!isProvider(value.provider) || !isModelId(value.model) || isRouterModel(value.model)) return null;
  const provider = value.provider;
  const search: SearchChoice = SEARCH_CHOICES.includes(value.search as SearchChoice) ? (value.search as SearchChoice) : 'off';
  const images = value.maxImages;
  const vision = value.vision === true;
  return {
    provider,
    model: value.model,
    // A choice this provider can't do is read as off: nothing reaches a search engine by mistake.
    search: search === 'auto' && !canSearchAuto(provider) ? 'off' : search,
    ...(value.uncensored === true ? { uncensored: true as const } : {}),
    // E2EE is Venice's (packages/llm-providers/src/e2ee.ts); PayPerQ refuses any call marked so, and its sealing is a different thing.
    ...(value.e2ee === true && provider === 'venice' ? { e2ee: true as const } : {}),
    // Zero data retention is PayPerQ's routing flag; Venice has none.
    ...(value.zdr === true && provider === 'payperq' ? { zdr: true as const } : {}),
    ...(vision ? { vision: true as const } : {}),
    ...(vision && typeof images === 'number' && Number.isInteger(images) && images >= 1 ? { maxImages: Math.min(images, MAX_LISTED_IMAGES) } : {}),
  };
}
