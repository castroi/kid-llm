import { bytesToHex } from '@noble/hashes/utils.js';
import { EhbpError, Identity } from 'ehbp';
import { checkedAddress } from './addresses';
import { AI_PROVIDERS, PPQ_PUBLISHED_PCR_URL, type AiProviderId } from './catalog';
import { attestationNonce, decryptPiece, encryptFor, looksEncrypted, modelKeyFrom, newClientKeys, quoteBytes, quoteIsNotDebug, quoteNamesKey, tdMeasurements, wipe, type TdMeasurements } from './e2ee';
import { dataUrl, sentFileName, type SentFile } from './files';
import { alwaysSearches, isModelId, isRouterModel, mayBeOpus48, sanitizeModels, sanitizePpqModels, type ModelInfo, type ModelKind } from './models';
import { acceptedPcr0From, checkNitroDocument, type NitroReport } from './nitroAttestation';
import { newRequestId, receiptReader, type PpqReceipt } from './ppqReceipt';
import { redactSecret } from './redact';
import { MAX_SOURCES, sanitizeSources, type Source } from './sources';
import { LineTooLongError, sseData } from './sse';
import { checkQuote } from './tdxQuote';
import type { ToolSpec } from './tools';

/**
 * One adapter per provider: how to ask for a chat answer and how to check a key.
 * Everything else (the timeout, telling a stop from a timeout, checking the answer) is
 * shared in src/ai/send.ts, so a new provider only describes its own request and response.
 * Adapted from kid-closet's packages/llm-providers/src/providers.ts.
 * Docs: Venice https://docs.venice.ai/api-reference/endpoint/chat/completions
 *       and https://docs.venice.ai/api-reference/endpoint/image/generate
 *       Files in a chat: https://docs.venice.ai/guides/features/vision and .../guides/features/file-inputs
 *       The list of models: https://docs.venice.ai/api-reference/endpoint/models/list
 *       PayPerQ https://ppq.ai/api-docs and https://ppq.ai/llms.txt (OpenAI-compatible)
 */

/** Why a call failed. The kid sees one friendly line; the parent area shows the reason. */
export type AiErrorReason =
  | 'unauthorized' // 401/403: wrong, disabled or restricted key
  | 'no-credit' // 402
  | 'rate-limited' // 429
  | 'bad-request' // 400/404/413/415: model name or request the provider doesn't accept
  | 'provider-down' // 5xx, or an error sent in the middle of an answer
  | 'refused' // the provider's content filter (also 422, and a picture it blurred or flagged)
  | 'network' // no answer, or the connection dropped: offline, or blocked for web pages (CORS)
  | 'timeout'
  | 'cancelled' // she pressed "עצירה"
  | 'not-verified' // end-to-end encryption: the enclave's attestation didn't pass, so nothing of hers was sent
  | 'bad-response'; // an answer with no text, far too long, or that could not be decrypted

export class AiError extends Error {
  /**
   * The provider's own message, for the parent area only: never shown to the kid, and never
   * stored, backed up or logged (a provider may quote part of the request in it). A real private
   * field, so spreading the error, `JSON.stringify` or a crash reporter that walks its fields
   * never sees it: it is read only on purpose, with `revealDetail`.
   */
  readonly #detail: string;

  constructor(
    readonly reason: AiErrorReason,
    detail = '',
  ) {
    // The reason only, so the detail can't travel with the error into a log or a crash report.
    super(reason);
    this.name = 'AiError';
    this.#detail = detail;
  }

  /** The provider's own message, for the parent area's screen only: never to store, back up, log or send. */
  revealDetail(): string {
    return this.#detail;
  }

  /** What the error says when written out as JSON: its kind only, never the detail. */
  toJSON(): { name: string; reason: AiErrorReason } {
    return { name: this.name, reason: this.reason };
  }
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** A tool the model asked for: its name and its arguments as the JSON text the model wrote. */
export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

/** One turn of the conversation, as it is sent to the provider. */
export interface ChatMessage {
  /** `tool`: what a tool answered to the call `toolCallId` (tools mode only). */
  role: 'user' | 'assistant' | 'tool';
  content: string;
  /** The pictures and documents she attached to this message, numbered (packages/llm-providers/src/files.ts). Only on a message of hers. */
  files?: SentFile[];
  /** On an answer: the tools it asked for, before the text that came after their results. */
  toolCalls?: ToolCall[];
  /** On a tool's answer: which call it answers. */
  toolCallId?: string;
}

export interface ChatCall {
  model: string;
  /** The baseline and the parent's instructions (src/ai/baseline.ts); sent first. From `sendChat` it always holds today's date at least; when it is empty, no system message is sent. */
  systemPrompt: string;
  /** The whole conversation so far, oldest first, ending with her new message. */
  messages: ChatMessage[];
  apiKey: string;
  signal: AbortSignal;
  fetch: FetchLike;
  /** Search mode: the provider looks the question up on the web before it answers. */
  webSearch: boolean;
  /** With `webSearch`, Venice only: the model decides whether to search (`enable_web_search: 'auto'`). Refused without `webSearch`, and by any other provider. */
  webSearchAuto?: boolean;
  /**
   * End-to-end encryption (packages/llm-providers/src/e2ee.ts): the enclave's attestation is checked first, every
   * message (earlier answers included) leaves the phone encrypted, and the answer is decrypted here.
   * Never together with `webSearch` or a file (refused).
   */
  e2ee: boolean;
  /**
   * PayPerQ only: ask for zero data retention (`provider: { zdr: true }`). PayPerQ then routes
   * only to endpoints with a ZDR policy and refuses the call (400 or 404) when there is none.
   * Venice ignores it.
   */
  zdr?: boolean;
  /** The tools the model may ask for (tools mode). Never together with `webSearch`, a file or `e2ee` (refused); earlier tool turns are sent only with tools offered. */
  tools?: ToolSpec[];
  /** Called with each piece of the answer as it arrives. */
  onDelta: (text: string) => void;
  /**
   * Called once, and only once what the kind says was proven (`AttestedEncryption`): for Venice's
   * E2EE when the attestation passed and the call is about to leave encrypted (every piece given to
   * onDelta after it was decrypted from the enclave); for PayPerQ once the answer carried the
   * seal's nonce and ehbp accepted it for this request: each frame is opened as it is read, and one
   * that doesn't open ends the call (`not-verified`). Never called for a plain call.
   */
  onAttestedEncryption?: (kind: AttestedEncryption) => void;
  /**
   * PayPerQ only: called with the routing receipt PayPerQ put in the stream (packages/llm-providers/src/ppqReceipt.ts),
   * and again when its signature line comes. PayPerQ's word: the app checks neither.
   */
  onReceipt?: (receipt: PpqReceipt) => void;
  /** Called whenever the provider sends anything, also while a model thinks before it writes. */
  onAlive: () => void;
}

export interface ChatResult {
  /** The whole answer: every piece given to onDelta, joined. */
  text: string;
  /** Why the provider stopped ("stop", "length", "content_filter"), when it said. */
  finishReason: string | null;
  /** Search mode only: the websites the answer was drawn from, when the provider named any (packages/llm-providers/src/sources.ts). */
  sources?: Source[];
  /** The tools the model asked for in this reply, when it asked for any; the phone calls them (src/ai/send.ts). */
  toolCalls?: ToolCall[];
}

/** A picture as it came from the provider and as it is kept on the phone. */
export interface GeneratedImage {
  type: ImageType;
  bytes: ArrayBuffer;
}

export const IMAGE_TYPES = ['image/webp', 'image/png', 'image/jpeg'] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];

/** Well above a real picture (a 1024 px WebP is under 1 MB); more than this is not downloaded or kept. */
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

export interface ImageCall {
  model: string;
  /** What was written for this picture, and nothing else. */
  prompt: string;
  /**
   * The child-safety line (src/ai/baseline.ts, `IMAGE_BASELINE`), sent after the prompt in every
   * picture request. Required and never empty: a picture call without it is refused, so a caller
   * can't leave it out by forgetting it.
   */
  safetyLine: string;
  apiKey: string;
  signal: AbortSignal;
  fetch: FetchLike;
}

export interface ProviderAdapter {
  streamChat(call: ChatCall): Promise<ChatResult>;
  /** Makes one picture. A picture the provider blurred or flagged is a refusal, never shown. */
  generateImage(call: ImageCall): Promise<GeneratedImage>;
  /** Resolves when the key works; the text, if any, is shown to the parent. */
  checkKey(call: { apiKey: string; signal: AbortSignal; fetch: FetchLike }): Promise<string | null>;
  /** The provider's models for the parent area's picker: text models first, then image models. Carries the key only. */
  listModels(call: { apiKey: string; signal: AbortSignal; fetch: FetchLike }): Promise<ModelInfo[]>;
}

/** Far above any real answer; stops a runaway stream from filling the phone's memory. */
export const MAX_ANSWER_CHARS = 200_000;

/** Tool calls kept from one reply; send.ts calls fewer and refuses the rest. More than this ends the answer. */
export const MAX_TOOL_CALLS_PER_REPLY = 16;
/** The arguments of one tool call, as JSON text. */
export const MAX_TOOL_ARGUMENTS_CHARS = 2_000;
/** What a tool call's id may look like: anything else is replaced (`call_<n>`). */
export const TOOL_CALL_ID = /^[A-Za-z0-9_.:-]{1,100}$/;

/** Some providers repeat the key in an auth error; it must never reach the screen or storage. The key taken out of a provider's message: an exact copy, a short form or a piece of it (packages/llm-providers/src/redact.ts). */
function redact(text: string, apiKey: string): string {
  return redactSecret(text, apiKey);
}

function reasonForStatus(status: number): AiErrorReason {
  if (status === 401 || status === 403) return 'unauthorized';
  if (status === 402) return 'no-credit';
  if (status === 429) return 'rate-limited';
  // 422: the provider's content policy refused the request.
  if (status === 422) return 'refused';
  if (status >= 500) return 'provider-down';
  return 'bad-request';
}

/** The message inside a provider's `error` field, whether it is text or `{ message }`. */
function errorMessage(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string') {
    return (error as { message: string }).message;
  }
  return '';
}

/** An error answer is a short JSON; more than this isn't downloaded. */
export const MAX_ERROR_BODY_CHARS = 16 * 1024;

/** A list of a few hundred models with their descriptions is well under this; more isn't downloaded. */
export const MAX_MODELS_BODY_CHARS = 4 * 1024 * 1024;

/** Reads at most `max` characters of a response and drops the rest. */
async function readLimitedText(response: Response, max: number): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  try {
    while (text.length <= max) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return text;
}

/** Reads a response's bytes, and gives up with `bad-response` past `max`. */
async function readLimitedBytes(response: Response, max: number): Promise<ArrayBuffer> {
  if (!response.body) return new ArrayBuffer(0);
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) throw new AiError('bad-response', 'picture too large');
      parts.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const whole = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.byteLength;
  }
  return whole.buffer;
}

/** Turns a failed response into an AiError, with the provider's message (without the key) when it sent one. */
async function failure(response: Response, apiKey: string): Promise<AiError> {
  let detail = '';
  try {
    const text = await readLimitedText(response, MAX_ERROR_BODY_CHARS);
    if (text.length <= MAX_ERROR_BODY_CHARS) detail = errorMessage((JSON.parse(text) as { error?: unknown })?.error);
  } catch {
    // not JSON, or cut off; the status says enough
  }
  return new AiError(reasonForStatus(response.status), `${response.status}${detail ? ` ${redact(detail, apiKey).slice(0, 300)}` : ''}`);
}

/**
 * Refuses, before anything is sent, a model name the app never calls: one that isn't a model's call
 * name (printable ASCII, no spaces, `isModelId`) or names a router (`isRouterModel`), which picks
 * another model per call. The same checks as `allowed` (src/storage/settings.ts), here as the last
 * line, so a caller that skips the settings still can't reach a router.
 */
function refuseUncallableModel(model: string): void {
  if (!isModelId(model) || isRouterModel(model)) throw new AiError('bad-request', 'not a model the app calls (a router, or not a model name)');
}

/**
 * Refuses, before anything is sent, a chat call whose parts don't belong together, as `sendChat`
 * (src/ai/send.ts) shapes every call: the model deciding when to search (`webSearchAuto`) only with a
 * search; a search with no file and no tool turn, since what goes into a search can reach a search
 * engine; tools with no search and no file; earlier tool turns only with tools offered, so a tool's
 * text never reaches a model without the lines about tool results. Here as the last line, so a
 * caller that skips `sendChat` still can't send such a call.
 */
function refuseUnshapedCall(chat: ChatCall): void {
  const withFile = chat.messages.some((message) => (message.files ?? []).length > 0);
  const withToolTurns = chat.messages.some((message) => message.role === 'tool' || (message.toolCalls ?? []).length > 0);
  const withTools = (chat.tools ?? []).length > 0;
  if (chat.webSearchAuto === true && !chat.webSearch) throw new AiError('bad-request', 'letting the model decide when to search needs web search');
  if (chat.webSearch && (withFile || withToolTurns)) throw new AiError('bad-request', 'a search call carries no file and no tool turns');
  if (withTools && (chat.webSearch || withFile)) throw new AiError('bad-request', 'tools never go with web search or a file');
  if (withToolTurns && !withTools) throw new AiError('bad-request', 'earlier tool turns go only with a call that offers tools');
}

/**
 * The text sent for a picture: what was written for it, then the child-safety line. A missing or
 * empty line is refused before anything is sent, never left out.
 */
export function picturePrompt(prompt: string, safetyLine: string): string {
  if (typeof safetyLine !== 'string' || safetyLine.trim() === '') throw new AiError('bad-request', 'a picture request needs the child-safety line');
  return `${prompt.trim()}\n\n${safetyLine.trim()}`;
}

/**
 * Calls fetch and maps "no answer at all" to `network` (offline, blocked by CORS, a redirect, or the
 * connection dropped). The address is checked first, outside the `try`, so one the app never calls
 * is refused (`bad-request`) before anything is sent, and never taken for a dropped connection.
 */
async function call(fetchFn: FetchLike, url: string, init: RequestInit): Promise<Response> {
  const address = checkedAddress(url);
  if (address === null) throw new AiError('bad-request', 'not an address the app calls');
  try {
    return await fetchFn(address, { ...init, ...SAFE_FETCH });
  } catch (err) {
    if (init.signal?.aborted) throw err; // send.ts tells a timeout from a stop
    throw new AiError('network', errorName(err));
  }
}

/**
 * For every call: never follow a redirect (it would resend the key and her whole conversation
 * to wherever it points), send no cookies, keep nothing in the HTTP cache, send no referrer.
 */
export const SAFE_FETCH = { redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' } as const;

/** The kind of failure only ("TypeError"), never its text: a message could quote the request. */
function errorName(err: unknown): string {
  return err instanceof Error ? err.name : 'Error';
}

function headers(apiKey: string, json: boolean): Record<string, string> {
  return json ? { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' } : { Authorization: `Bearer ${apiKey}` };
}

interface StreamChunk {
  error?: unknown;
  /** `annotations`: the pages a web search found, as OpenAI-style `url_citation`s (PayPerQ). */
  choices?: { delta?: { content?: unknown; tool_calls?: unknown; annotations?: unknown }; finish_reason?: unknown }[];
  /** Venice: the pages a web search found, in `web_search_citations` (its docs: "in the first chunk of a streaming result"). */
  venice_parameters?: { web_search_citations?: unknown } | null;
}

/**
 * Reads a streamed chat answer in the OpenAI-compatible format: one JSON chunk per
 * "data:" line with the next piece of text, then "data: [DONE]".
 */
/**
 * `sealed`: the answer came through an EHBP seal (PayPerQ). EHBP 0.2 doesn't mark the end of a
 * sealed body, so a host can cut it between frames and the rest reads as a shorter answer: such
 * an answer must end the way a whole one does (`[DONE]` or a finish reason, inside the seal), and
 * a frame that doesn't open is a seal that failed, never a cut connection.
 */
async function readChatStream(response: Response, { apiKey, signal, webSearch, onDelta, onAlive }: ChatCall, decrypt?: (content: string) => string, onComment?: (comment: string) => void, sealed = false): Promise<ChatResult> {
  if (!response.body) throw new AiError('bad-response', 'no answer body');
  let text = '';
  let finishReason: string | null = null;
  let sources: Source[] = [];
  // Tool calls arrive in pieces, each piece naming the call by its index.
  const calls: ToolCall[] = [];
  // An exception from the screen's own code is not a network failure; it passes through as it is.
  const fromCaller: { thrown: boolean; error?: unknown } = { thrown: false };
  let done = false;
  try {
    for await (const data of sseData(response.body, signal, onComment)) {
      // After her stop (or a timeout) nothing more is written, even if a whole line was already waiting.
      if (signal.aborted) break;
      onAlive();
      if (data === '[DONE]') {
        done = true;
        break;
      }
      let chunk: StreamChunk | null;
      try {
        chunk = JSON.parse(data) as StreamChunk | null;
      } catch {
        continue; // a keep-alive or a line we don't know; the text lines still count
      }
      if (chunk?.error) throw new AiError('provider-down', redact(errorMessage(chunk.error), apiKey).slice(0, 300));
      // Read in search mode only, wherever in the stream they arrive; the first list that
      // holds a usable address is kept. Only the addresses are taken (packages/llm-providers/src/sources.ts).
      if (webSearch && sources.length === 0) sources = sanitizeSources(chunk?.venice_parameters?.web_search_citations);
      const choice = chunk?.choices?.[0];
      if (webSearch && sources.length === 0) sources = sanitizeSources(urlCitations(choice?.delta?.annotations));
      if (typeof choice?.finish_reason === 'string') finishReason = choice.finish_reason;
      collectToolCalls(calls, choice?.delta?.tool_calls);
      const content = choice?.delta?.content;
      const delta = typeof content === 'string' && content && decrypt ? decrypt(content) : content;
      if (typeof delta === 'string' && delta) {
        text += delta;
        if (text.length > MAX_ANSWER_CHARS) throw new AiError('bad-response', 'answer too long');
        try {
          onDelta(delta);
        } catch (error) {
          fromCaller.thrown = true;
          fromCaller.error = error;
          throw error;
        }
      }
    }
    // A stop or a timeout ends the stream quietly (sse.ts); say so, for send.ts to name it.
    if (signal.aborted) throw new DOMException('The answer was stopped', 'AbortError');
    // An empty reason says nothing: only `[DONE]` or a named reason ends a sealed answer.
    if (sealed && !done && !finishReason) throw new AiError('not-verified', 'the sealed answer ended before its end');
  } catch (err) {
    if (err instanceof AiError || signal.aborted || (fromCaller.thrown && fromCaller.error === err)) throw err;
    if (err instanceof LineTooLongError) throw new AiError('bad-response', 'line too long');
    if (sealed && (err instanceof EhbpError || err instanceof SealedFrameError)) throw new AiError('not-verified', 'the answer could not be opened');
    throw new AiError('network', errorName(err));
  }
  const toolCalls = calls.filter((c) => c.name !== '');
  return { text, finishReason, ...(sources.length > 0 ? { sources } : {}), ...(toolCalls.length > 0 ? { toolCalls } : {}) };
}

/**
 * The pages of OpenAI-style annotations (`{ type: 'url_citation', url_citation: { url, title } }`),
 * as objects with a `url` for `sanitizeSources`, which keeps only the address. Anything else is dropped.
 */
function urlCitations(annotations: unknown): unknown[] {
  if (!Array.isArray(annotations)) return [];
  return annotations.flatMap((item: unknown) => {
    if (!item || typeof item !== 'object') return [];
    const { type, url_citation } = item as { type?: unknown; url_citation?: unknown };
    return type === 'url_citation' && url_citation && typeof url_citation === 'object' ? [url_citation] : [];
  });
}

/** Adds the pieces of tool calls in one streamed chunk to `calls`. A call is named by its `index`; its arguments come in pieces. */
function collectToolCalls(calls: ToolCall[], pieces: unknown): void {
  if (!Array.isArray(pieces)) return;
  pieces.forEach((raw: unknown, position) => {
    if (!raw || typeof raw !== 'object') return;
    const piece = raw as { index?: unknown; id?: unknown; function?: { name?: unknown; arguments?: unknown } };
    const index = typeof piece.index === 'number' && Number.isInteger(piece.index) && piece.index >= 0 ? piece.index : position;
    if (index >= MAX_TOOL_CALLS_PER_REPLY) throw new AiError('bad-response', 'too many tool calls');
    while (calls.length <= index) calls.push({ id: '', name: '', arguments: '' });
    const call = calls[index];
    if (call.id === '' && typeof piece.id === 'string' && TOOL_CALL_ID.test(piece.id)) call.id = piece.id;
    const fn = piece.function && typeof piece.function === 'object' ? piece.function : {};
    // The name comes whole in one piece; a provider that repeats it doesn't make it longer.
    if (call.name === '' && typeof fn.name === 'string') call.name = fn.name.slice(0, 100);
    if (typeof fn.arguments === 'string') {
      call.arguments += fn.arguments;
      if (call.arguments.length > MAX_TOOL_ARGUMENTS_CHARS) throw new AiError('bad-response', 'tool arguments too long');
    }
    if (call.id === '') call.id = `call_${index}`;
  });
}

/**
 * One turn as Venice takes it. A message with files is sent in parts: her text first, then
 * each file inside the request itself as a `data:` address, by its number. A picture goes to a
 * vision model as it is, after a line with its number ("Picture 2:"), since a picture has no
 * name of its own in the request; a document goes under a made-up name with its number
 * (`file-3.pdf`), and Venice turns it into text before the model sees it.
 * Docs: https://docs.venice.ai/guides/features/file-inputs (one `file` block per file, the text first)
 */
function veniceMessage({ role, content, files, toolCalls, toolCallId }: ChatMessage): unknown {
  if (role === 'tool') return { role, tool_call_id: toolCallId ?? '', content };
  if (role === 'assistant' && toolCalls && toolCalls.length > 0) {
    return { role, content, tool_calls: toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments } })) };
  }
  if (!files || files.length === 0 || role !== 'user') return { role, content };
  const parts = files.flatMap((file): unknown[] =>
    file.kind === 'image'
      ? [
          { type: 'text', text: `Picture ${file.number}:` },
          { type: 'image_url', image_url: { url: dataUrl(file) } },
        ]
      : [{ type: 'file', file: { file_data: dataUrl(file), filename: sentFileName(file.kind, file.number) } }],
  );
  return { role, content: [{ type: 'text', text: content }, ...parts] };
}

/**
 * The checks `attest` makes, in the order it makes them. Each one is an `if` in `attest`:
 * - answer: Venice answered the attestation request with something that reads as one
 * - provider-verdict: Venice's own verdict (`verified: true`): Venice's word, not proof
 * - nonce: Venice's unsigned answer echoes this check's nonce (proven only by `bound`)
 * - model: Venice's unsigned answer names the model asked about (never proven: the name is not in the quote)
 * - not-debug: a TDX quote that can be read, and not in debug mode (proven once `intel` passes: the bit is signed)
 * - model-key: a model key that is a valid point
 * - intel: Intel hardware signed the quote, from Intel's root key pinned in the app (tdxQuote.ts)
 * - bound: the signed quote holds this model key and this check's nonce
 */
export const ENCLAVE_STEPS = ['answer', 'provider-verdict', 'nonce', 'model', 'not-debug', 'model-key', 'intel', 'bound'] as const;
export type EnclaveStep = (typeof ENCLAVE_STEPS)[number];

/** What one run of `attest` got to: filled as it goes, so it holds only what was checked. */
interface AttestTrace {
  passed: EnclaveStep[];
  nonce?: string;
  model?: string;
  quote?: Uint8Array;
  keyAddress?: string;
}

/**
 * The outcome of checking an enclave on its own, for the parent's panel: exactly what `attest`
 * (the same check every encrypted call makes) checked and read, and nothing else.
 */
export interface EnclaveReport {
  /** The checks that passed, in order. */
  passed: EnclaveStep[];
  /** The check that failed and why (for the parent only); null when every check passed. Checks after it were not made. */
  /** The error itself, not a copy of its detail, so the detail stays behind `revealDetail` here too. */
  failed: { step: EnclaveStep; reason: AiErrorReason; error: AiError } | null;
  /** The nonce this check sent, as hex. */
  nonce: string;
  /** The model the attestation named, once that check passed. */
  model: string | null;
  /** The model key's address, as the Intel-signed quote holds it, once the key and nonce were found there. */
  keyAddress: string | null;
  /** The TD report's values, only from a quote whose Intel signature passed. Compared with nothing. */
  measurements: TdMeasurements | null;
}

/**
 * Checks `model`'s enclave the way every encrypted call does (`attest`), and sends nothing else:
 * the call carries the key, the model's name and a fresh nonce. A failed check is a report, not an error; a stop
 * or a time-out still rejects.
 */
export async function checkEnclave(call: { model: string; apiKey: string; signal: AbortSignal; fetch: FetchLike }): Promise<EnclaveReport> {
  const trace: AttestTrace = { passed: [] };
  let failed: EnclaveReport['failed'] = null;
  try {
    await attest(call.model, call.apiKey, call.signal, call.fetch, trace);
  } catch (err) {
    if (call.signal.aborted || !(err instanceof AiError)) throw err;
    failed = { step: ENCLAVE_STEPS[trace.passed.length], reason: err.reason, error: err };
  }
  return {
    passed: [...trace.passed],
    failed,
    nonce: trace.nonce ?? '',
    model: trace.model ?? null,
    keyAddress: trace.keyAddress ?? null,
    measurements: trace.quote ? tdMeasurements(trace.quote) : null,
  };
}

/** An attestation is one JSON answer with a TDX quote and maybe GPU evidence; more than this isn't downloaded. */
export const MAX_ATTESTATION_BODY_CHARS = 1024 * 1024;

/**
 * Asks Venice for the enclave's attestation for `model`, with a fresh 32-byte nonce, and
 * makes the checks the docs list: Venice's own verification passed, the nonce came back,
 * it is the model asked for, the TDX quote is not in debug mode, and the model's key is a
 * valid point. Then two checks that don't rest on Venice's word: Intel hardware signed the
 * quote (tdxQuote.ts), and the quote itself holds this model key and this call's nonce
 * (e2ee.ts, `quoteNamesKey`). So a key that no Intel TDX machine vouched for, or a quote
 * made for another call, fails.
 * Anything missing or unreadable fails: then nothing of hers is sent.
 * What this does NOT prove: which software runs in the enclave (the quote's measurements
 * are not compared with anything), that the processor's firmware is up to date or its
 * certificate not revoked, and the NVIDIA GPU evidence. A provider that runs other software
 * on a real Intel TDX machine passes, and so does a key it made itself and had such a
 * machine put in a quote. Returns the model's key, checked and as given.
 * Docs: https://docs.venice.ai/guides/features/tee-e2ee-models#step-3-fetch-and-verify-tee-attestation
 */
async function attest(model: string, apiKey: string, signal: AbortSignal, fetchFn: FetchLike, trace?: AttestTrace): Promise<{ key: string; asGiven: string }> {
  refuseUncallableModel(model);
  const nonce = attestationNonce();
  // Each check is noted only once it passed, so a trace never says more than was checked.
  const passed = (step: EnclaveStep) => trace?.passed.push(step);
  if (trace) trace.nonce = nonce;
  const url = `${AI_PROVIDERS.venice.endpoints.attestation}?model=${encodeURIComponent(model)}&nonce=${nonce}`;
  const response = await call(fetchFn, url, { method: 'GET', headers: headers(apiKey, false), signal });
  if (!response.ok) throw await failure(response, apiKey);
  let text: string;
  try {
    text = await readLimitedText(response, MAX_ATTESTATION_BODY_CHARS);
  } catch (err) {
    if (signal.aborted) throw err; // send.ts tells a timeout from a stop
    throw new AiError('network', errorName(err));
  }
  if (text.length > MAX_ATTESTATION_BODY_CHARS) throw new AiError('not-verified', 'attestation too long');
  let report: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    report = parsed as Record<string, unknown>;
  } catch {
    throw new AiError('not-verified', 'attestation unreadable');
  }
  passed('answer');
  if (report.verified !== true) throw new AiError('not-verified', 'attestation not verified by the provider');
  passed('provider-verdict');
  if (typeof report.nonce !== 'string' || report.nonce.toLowerCase() !== nonce) throw new AiError('not-verified', 'attestation nonce mismatch');
  passed('nonce');
  // In any letter case: a name typed by hand may differ from the provider's in case only.
  if (typeof report.model !== 'string' || report.model.toLowerCase() !== model.toLowerCase()) throw new AiError('not-verified', 'attestation is for another model');
  passed('model');
  if (trace) trace.model = report.model;
  const quote = typeof report.intel_quote === 'string' ? quoteBytes(report.intel_quote) : null;
  if (!quote || !quoteIsNotDebug(report.intel_quote)) throw new AiError('not-verified', 'enclave in debug mode, or no readable TDX quote');
  passed('not-debug');
  const given = report.signing_key ?? report.signing_public_key;
  const key = modelKeyFrom(given);
  if (!key || typeof given !== 'string') throw new AiError('not-verified', 'no usable model key in the attestation');
  passed('model-key');
  // The phone's clock decides whether Intel's certificates are in date.
  const signed = await checkQuote(quote, Date.now());
  if (!signed.ok) throw new AiError('not-verified', `TDX quote: ${signed.why}`);
  passed('intel');
  // Only now are the quote's values Intel-signed, so only now are they kept for showing.
  if (trace) trace.quote = quote;
  if (!quoteNamesKey(signed.reportData, key, nonce)) throw new AiError('not-verified', 'the TDX quote does not hold this model key and this nonce');
  passed('bound');
  if (trace) trace.keyAddress = `0x${bytesToHex(signed.reportData.subarray(0, 20))}`;
  // The header carries the key as the attestation gave it, as in the docs' example; it is hex, so it is safe in a header.
  return { key, asGiven: given };
}

/** The three headers that switch E2EE on, and no message, of any role, that isn't encrypted. */
export function encryptedRequestProblem(headers: Record<string, string>, messages: readonly { role: string; content: unknown }[]): string | null {
  if (!/^04[0-9a-f]{128}$/.test(headers['X-Venice-TEE-Client-Pub-Key'] ?? '')) return 'no valid client key header';
  if (modelKeyFrom(headers['X-Venice-TEE-Model-Pub-Key']) === null) return 'no valid model key header';
  if (headers['X-Venice-TEE-Signing-Algo'] !== 'ecdsa') return 'no signing algorithm header';
  for (const { role, content } of messages) {
    if (typeof content !== 'string' || !looksEncrypted(content)) return `a ${role} message that is not encrypted`;
  }
  return null;
}

/**
 * The same chat call, end-to-end encrypted: a key pair for this call only, the enclave's
 * attestation checked, every message (earlier answers included) encrypted to the model's key, the
 * three X-Venice-TEE headers, and every piece of the answer decrypted. A piece that is
 * not encrypted, or that doesn't decrypt, ends the call: with E2EE on, a plain piece was
 * not written by the holder of the attested key.
 * Docs: https://docs.venice.ai/guides/features/tee-e2ee-models#e2ee-models
 */
async function streamChatE2ee(chat: ChatCall): Promise<ChatResult> {
  const { model, systemPrompt, messages, apiKey, signal, fetch } = chat;
  if (chat.webSearch || messages.some((message) => (message.files ?? []).length > 0)) {
    // send.ts never asks for this; a file or a search would need the plain text outside the enclave.
    throw new AiError('bad-request', 'web search and files are not sent end-to-end encrypted');
  }
  if ((chat.tools ?? []).length > 0 || messages.some((message) => message.role === 'tool' || (message.toolCalls ?? []).length > 0)) {
    // send.ts never asks for this either: the phone reads and calls tools, so their text is outside the enclave anyway.
    throw new AiError('bad-request', 'tools are not sent end-to-end encrypted');
  }
  const keys = newClientKeys();
  try {
    const modelKey = await attest(model, apiKey, signal, fetch);
    // Stopped (or timed out) while the attestation was checked: her messages are not sent.
    if (signal.aborted) throw new DOMException('The answer was stopped', 'AbortError');
    // Every message is encrypted, earlier answers included: the enclave refuses a call with any
    // plain text in it, so a plain answer broke every second message of a chat (the docs name only
    // system and user messages, but github.com/elkimek/venice-e2ee and jooray/venice-e2ee-proxy encrypt every role).
    const sent = [...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []), ...messages.map(({ role, content }) => ({ role, content }))].map((message) => ({
      role: message.role,
      content: encryptFor(modelKey.key, message.content),
    }));
    const sentHeaders: Record<string, string> = {
      ...headers(apiKey, true),
      'X-Venice-TEE-Client-Pub-Key': keys.publicKeyHex,
      'X-Venice-TEE-Model-Pub-Key': modelKey.asGiven,
      'X-Venice-TEE-Signing-Algo': 'ecdsa',
    };
    // Checked once more just before it leaves: without these headers Venice would not treat the call as E2EE.
    const problem = encryptedRequestProblem(sentHeaders, sent);
    if (problem) throw new AiError('bad-request', problem);
    // Only now: the attestation passed and nothing in the call is plain. The answer is marked as encrypted.
    chat.onAttestedEncryption?.('e2ee-to-attested-model');
    const init: RequestInit = {
      method: 'POST',
      headers: sentHeaders,
      body: JSON.stringify({
        model,
        messages: sent,
        stream: true,
        venice_parameters: { include_venice_system_prompt: false },
      }),
      signal,
    };
    const response = await call(fetch, AI_PROVIDERS.venice.endpoints.chat, init);
    if (!response.ok) throw await failure(response, apiKey);
    return await readChatStream(response, chat, (content) => {
      if (!looksEncrypted(content)) throw new AiError('bad-response', 'an unencrypted piece in an encrypted answer');
      try {
        return decryptPiece(keys.secretKey, content);
      } catch {
        // The docs: don't show decryption errors; the reason is enough.
        throw new AiError('bad-response', 'a piece of the answer could not be decrypted');
      }
    });
  } finally {
    wipe(keys);
  }
}

const venice: ProviderAdapter = {
  async streamChat(chat) {
    refuseUncallableModel(chat.model);
    refuseUnshapedCall(chat);
    if (chat.e2ee) return streamChatE2ee(chat);
    const { model, systemPrompt, messages, apiKey, signal, fetch, webSearch, webSearchAuto, tools } = chat;
    const init: RequestInit = {
      method: 'POST',
      headers: headers(apiKey, true),
      body: JSON.stringify({
        model,
        messages: [...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []), ...messages.map(veniceMessage)],
        stream: true,
        // The tools the parent turned on, with every request of the answer: the provider keeps nothing between calls.
        // `tool_choice` is never sent: the model decides, and Venice has refused it.
        ...(tools && tools.length > 0 ? { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
        // Venice adds its own system prompt unless told not to; only the parent's goes with her chat.
        // Search mode always searches ("on"), so she gets what she picked; other modes never do.
        // In search mode only, Venice also reads up to 5 addresses written in her message
        // (enable_web_scraping); for a message with an address that replaces the web search.
        // In a parent's own chat the parent may let the model decide ('auto').
        venice_parameters: { include_venice_system_prompt: false, ...(webSearch ? { enable_web_search: webSearchAuto ? 'auto' : 'on', enable_web_scraping: true } : {}) },
      }),
      signal,
    };
    const response = await call(fetch, AI_PROVIDERS.venice.endpoints.chat, init);
    if (!response.ok) throw await failure(response, apiKey);
    return readChatStream(response, chat);
  },
  async generateImage({ model, prompt, safetyLine, apiKey, signal, fetch }) {
    refuseUncallableModel(model);
    const fullPrompt = picturePrompt(prompt, safetyLine);
    const init: RequestInit = {
      method: 'POST',
      headers: headers(apiKey, true),
      // safe_mode stays on (Venice's default) and is always sent: it's a kid's app.
      // The picture comes back as the answer's bytes, so the refusal headers below come with it.
      body: JSON.stringify({ model, prompt: fullPrompt, safe_mode: true, return_binary: true, format: 'webp' }),
      signal,
    };
    const response = await call(fetch, AI_PROVIDERS.venice.endpoints.image, init);
    if (!response.ok) throw await failure(response, apiKey);
    // With safe mode on, an adult picture comes back blurred, and one against the provider's
    // terms comes back flagged; Venice says which in two headers. A picture is shown only
    // when both say "false". A header that is missing counts as a refusal too: a web page
    // can read these headers only if Venice exposes them (CORS), and a picture nobody could
    // check is not shown to her.
    const checkedFine = response.headers.get('x-venice-is-blurred') === 'false' && response.headers.get('x-venice-is-content-violation') === 'false';
    if (!checkedFine) {
      const unreadable = response.headers.get('x-venice-is-blurred') === null || response.headers.get('x-venice-is-content-violation') === null;
      await response.body?.cancel().catch(() => undefined);
      throw new AiError('refused', unreadable ? 'the picture safety headers could not be read' : '');
    }
    const type = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (!(IMAGE_TYPES as readonly string[]).includes(type)) {
      await response.body?.cancel().catch(() => undefined);
      throw new AiError('bad-response', 'not a picture');
    }
    let bytes: ArrayBuffer;
    try {
      bytes = await readLimitedBytes(response, MAX_IMAGE_BYTES);
    } catch (err) {
      if (err instanceof AiError || signal.aborted) throw err; // send.ts tells a timeout from a stop
      throw new AiError('network', errorName(err));
    }
    if (bytes.byteLength === 0) throw new AiError('bad-response', 'empty picture');
    return { type: type as ImageType, bytes };
  },
  async checkKey({ apiKey, signal, fetch }) {
    const response = await call(fetch, AI_PROVIDERS.venice.endpoints.check, { method: 'GET', headers: headers(apiKey, false), signal });
    if (!response.ok) throw await failure(response, apiKey);
    return null;
  },
  async listModels(request) {
    const [text, image] = await Promise.all([veniceModels('text', request), veniceModels('image', request)]);
    return [...text, ...image];
  },
};

/** One kind of Venice's models ("text" or "image"), read with a size limit and cleaned (packages/llm-providers/src/models.ts). */
async function veniceModels(kind: ModelKind, { apiKey, signal, fetch }: { apiKey: string; signal: AbortSignal; fetch: FetchLike }): Promise<ModelInfo[]> {
  const response = await call(fetch, `${AI_PROVIDERS.venice.endpoints.models}?type=${kind}`, { method: 'GET', headers: headers(apiKey, false), signal });
  if (!response.ok) throw await failure(response, apiKey);
  let text: string;
  try {
    text = await readLimitedText(response, MAX_MODELS_BODY_CHARS);
  } catch (err) {
    if (signal.aborted) throw err; // send.ts tells a timeout from a stop
    throw new AiError('network', errorName(err));
  }
  if (text.length > MAX_MODELS_BODY_CHARS) throw new AiError('bad-response', 'models list too long');
  let list: unknown;
  try {
    list = JSON.parse(text);
  } catch {
    throw new AiError('bad-response', 'models list unreadable');
  }
  return sanitizeModels(list, kind);
}

/**
 * PayPerQ: an OpenAI-compatible gateway to many providers' models.
 * - A turn is sent as for Venice (`veniceMessage`, OpenAI's format): files inside the request
 *   as `data:` addresses, tool calls and their answers.
 * - Search mode turns on its `web` plugin, which searches before the model answers (Exa, or the
 *   model's own provider's search for some models); the pages come back as `url_citation`
 *   annotations. It reads no addresses written in her message.
 * - No end-to-end encryption by the app: PayPerQ's own enclave seals the call (its `private/*`
 *   models run in Tinfoil enclaves), which the app can't check from a browser yet. A call
 *   marked `e2ee` is refused, so nothing goes out believed encrypted when it is not.
 * - No drawing (packages/llm-providers/src/catalog.ts) and no key check: it has no endpoint for either that the app can use.
 * Docs: https://ppq.ai/api-docs, https://ppq.ai/llms.txt ("Online Mode (Web Search)")
 */
const payperq: ProviderAdapter = {
  async streamChat(chat) {
    // send.ts takes `e2ee` from a tag a PayPerQ model never has; one left over from another provider fails closed.
    if (chat.e2ee) throw new AiError('bad-request', 'PayPerQ calls are not end-to-end encrypted by the app');
    refuseUncallableModel(chat.model);
    refuseUnshapedCall(chat);
    // Only Venice lets the model decide when to search; PayPerQ would search on every call instead.
    if (chat.webSearchAuto === true) throw new AiError('bad-request', 'only Venice lets the model decide when to search');
    const { model, systemPrompt, messages, apiKey, signal, fetch, webSearch, tools, zdr } = chat;
    // PayPerQ drops the caller's `zdr` for Claude Opus 4.8 with web search (ppq-enclave-proxy,
    // routing.mjs `opus48Web`), so such a call would go without it: refused, nothing sent. A model
    // that searches on every call counts as searching, whatever `webSearch` says.
    if (zdr && (webSearch || alwaysSearches(model)) && mayBeOpus48(model)) throw new AiError('bad-request', 'PayPerQ drops zero data retention for Claude Opus 4.8 with web search');
    const init: RequestInit = {
      method: 'POST',
      headers: headers(apiKey, true),
      body: JSON.stringify({
        model,
        messages: [...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []), ...messages.map(veniceMessage)],
        stream: true,
        // As for Venice: the tools that are on, with every request; `tool_choice` is never sent.
        ...(tools && tools.length > 0 ? { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
        // Search mode always searches; other modes never do. At most 5 pages, as many as are shown.
        ...(webSearch ? { plugins: [{ id: 'web', max_results: MAX_SOURCES }] } : {}),
        // Only for a model PayPerQ tags `zdr`: route only to endpoints that keep nothing, or refuse.
        ...(zdr ? { provider: { zdr: true } } : {}),
      }),
      signal,
    };
    // Every message goes sealed to the enclave the phone has just checked, as PayPerQ means a
    // browser to send (its README, "EHBP: why a second layer still exists"): a page can't see
    // which certificate its connection used, so only a key from the AWS-signed attestation
    // keeps PayPerQ's other servers out. A check that doesn't pass sends nothing of hers.
    const enclave = await checkPpqEnclave({ signal, fetch, now: Date.now() });
    if (enclave.sealTo === null) throw new AiError('not-verified', `PayPerQ's enclave, ${enclave.failed?.step ?? 'key'}: ${enclave.failed?.why ?? 'no key to seal to'}`);
    const url = AI_PROVIDERS.payperq.endpoints.chat;
    const identity = await Identity.fromPublicKeyHex(enclave.sealTo);
    const { request: sealed, context } = await identity.encryptRequestWithContext(new Request(url, { method: 'POST', headers: init.headers, body: init.body }));
    const encapsulated = sealed.headers.get('Ehbp-Encapsulated-Key');
    if (!context || !encapsulated) throw new AiError('not-verified', 'the message could not be sealed');
    const body = new Uint8Array(await sealed.arrayBuffer());
    // A fresh random id for this call, which the enclave writes back into its receipt: it ties the
    // receipt to this call. It says nothing about her; EHBP seals the body only, so it is seen in the clear.
    const requestId = newRequestId();
    const response = await call(fetch, url, { ...init, headers: { ...headers(apiKey, true), 'Ehbp-Encapsulated-Key': encapsulated, 'x-request-id': requestId }, body });
    // A refusal (no key, no credit) comes back unsealed, as PayPerQ sends errors.
    if (!response.ok) throw await failure(response, apiKey);
    // An answer that isn't sealed to this request was not written by the enclave that opened it.
    if (!response.headers.get('Ehbp-Response-Nonce')) throw new AiError('not-verified', 'the answer came back unsealed');
    let opened: Response;
    try {
      // Frames are checked for size before ehbp gathers them (`limitFrames`).
      opened = await identity.decryptResponseWithContext(new Response(response.body ? limitFrames(response.body) : null, { status: response.status, headers: response.headers }), context);
    } catch {
      throw new AiError('not-verified', 'the answer could not be opened');
    }
    chat.onAttestedEncryption?.('sealed-to-attested-ppq-proxy');
    // The receipt rides as a comment line before the answer, inside the seal; a reader for this call only.
    const onReceipt = chat.onReceipt;
    return readChatStream(opened, chat, undefined, onReceipt ? receiptReader(onReceipt, requestId) : undefined, true);
  },
  async generateImage() {
    // modelFor never gives a drawing model for PayPerQ; this is the last line of that rule.
    throw new AiError('refused', 'PayPerQ pictures have no safety check the app can read');
  },
  async checkKey({ signal, fetch }) {
    // PayPerQ has no call that checks an API key without running a model; its list of models
    // takes no key. Reaching the list shows the phone can reach PayPerQ (the CSP and the network);
    // the parent area says the key itself is checked by the first message (`canCheckKey`).
    await ppqModels(signal, fetch);
    return null;
  },
  async listModels({ signal, fetch }) {
    return ppqModels(signal, fetch);
  },
};

/**
 * What was proven before a call left, named for exactly that and no more:
 * - `e2ee-to-attested-model` (Venice): the enclave's attestation passed every check `attest` makes
 *   (Intel's signature on the quote, this call's nonce, the model key it names), and every message
 *   was encrypted to that key. It doesn't prove which software runs there (see `attest`).
 * - `sealed-to-attested-ppq-proxy` (PayPerQ): the request was sealed to the key a checked AWS Nitro
 *   document named, and the answer opened from that seal. PayPerQ's enclave then forwards the
 *   text in the clear to the model's provider: it is not encrypted to the model.
 */
export type AttestedEncryption = 'e2ee-to-attested-model' | 'sealed-to-attested-ppq-proxy';

/** Far larger than any frame of a streamed answer (a few words each); a longer one is refused before it is gathered. */
export const MAX_SEALED_FRAME_BYTES = 1024 * 1024;

class SealedFrameError extends Error {}

/**
 * Passes a sealed EHBP body on unchanged, checking each frame's length prefix (`[u32 BE len]`)
 * as it goes: ehbp 0.2 gathers a whole frame before opening it, whatever length it claims, so a
 * hostile host could make it hold any amount. A frame claiming more than the limit ends the answer.
 */
function limitFrames(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  let header: number[] = [];
  let remaining = 0;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        for (let i = 0; i < chunk.length; ) {
          if (remaining > 0) {
            const take = Math.min(remaining, chunk.length - i);
            remaining -= take;
            i += take;
            continue;
          }
          header.push(chunk[i++]);
          if (header.length === 4) {
            remaining = ((header[0] << 24) | (header[1] << 16) | (header[2] << 8) | header[3]) >>> 0;
            header = [];
            if (remaining > MAX_SEALED_FRAME_BYTES) throw new SealedFrameError('a sealed frame too long');
          }
        }
        controller.enqueue(chunk);
      },
    }),
  );
}

/** Far larger than PayPerQ's attestation answer (a few kilobytes of base64) or its published list. */
export const MAX_PPQ_ATTESTATION_CHARS = 64 * 1024;

/** What checking PayPerQ's enclave found (`checkPpqEnclave`). */
export interface PpqEnclaveReport extends NitroReport {
  /** The nonce this check sent, as hex. */
  nonce: string;
  /** The PCR0 values PayPerQ publishes, as read now; null when the list couldn't be read. */
  published: string[] | null;
}

/** A JSON answer read with a size limit; null for one that isn't OK, too long, or not JSON. */
async function limitedJson(fetchFn: FetchLike, url: string, signal: AbortSignal): Promise<unknown> {
  let response: Response;
  try {
    response = await call(fetchFn, url, { method: 'GET', signal });
  } catch (err) {
    // A stop or a time-out rejects; a network failure is a check that can't be made. An address the
    // app never calls is a refusal, never taken for an outage.
    if (signal.aborted || (err instanceof AiError && err.reason === 'bad-request')) throw err;
    return null;
  }
  if (!response.ok) return null;
  let text: string;
  try {
    text = await readLimitedText(response, MAX_PPQ_ATTESTATION_CHARS);
  } catch (err) {
    if (signal.aborted) throw err;
    return null;
  }
  if (text.length > MAX_PPQ_ATTESTATION_CHARS) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/**
 * Checks PayPerQ's enclave now (packages/llm-providers/src/nitroAttestation.ts): asks it for its AWS attestation
 * with a fresh 16-byte nonce, and reads the PCR0 values PayPerQ publishes. Neither call carries
 * a key or anything of hers. A failed check is a report, not an error; a stop or a time-out
 * still rejects.
 */
export async function checkPpqEnclave(options: { signal: AbortSignal; fetch: FetchLike; now: number }): Promise<PpqEnclaveReport> {
  const { signal, fetch: fetchFn, now } = options;
  const nonce = bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
  const [answer, list] = await Promise.all([
    limitedJson(fetchFn, `${AI_PROVIDERS.payperq.endpoints.attestation}?nonce=${nonce}`, signal),
    limitedJson(fetchFn, PPQ_PUBLISHED_PCR_URL, signal),
  ]);
  const published = acceptedPcr0From(list);
  const document = typeof answer === 'object' && answer !== null && !Array.isArray(answer) ? (answer as Record<string, unknown>).attestation_document_b64 : undefined;
  if (typeof document !== 'string') {
    return { passed: [], failed: { step: 'document', why: 'PayPerQ gave no readable attestation' }, values: null, sealTo: null, nonce, published };
  }
  return { ...(await checkNitroDocument(document, nonce, published, now)), nonce, published };
}

/** PayPerQ's chat models, read with a size limit and cleaned (packages/llm-providers/src/models.ts). The list needs no key, so none is sent. */
async function ppqModels(signal: AbortSignal, fetchFn: FetchLike): Promise<ModelInfo[]> {
  const response = await call(fetchFn, `${AI_PROVIDERS.payperq.endpoints.models}?type=chat`, { method: 'GET', signal });
  if (!response.ok) throw await failure(response, '');
  let text: string;
  try {
    text = await readLimitedText(response, MAX_MODELS_BODY_CHARS);
  } catch (err) {
    if (signal.aborted) throw err; // send.ts tells a timeout from a stop
    throw new AiError('network', errorName(err));
  }
  if (text.length > MAX_MODELS_BODY_CHARS) throw new AiError('bad-response', 'models list too long');
  let list: unknown;
  try {
    list = JSON.parse(text);
  } catch {
    throw new AiError('bad-response', 'models list unreadable');
  }
  return sanitizePpqModels(list);
}

export const ADAPTERS: Record<AiProviderId, ProviderAdapter> = { venice, payperq };
