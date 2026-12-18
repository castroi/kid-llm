import { IMAGE_BASELINE, systemPromptFor } from './baseline';
import type { PpqReceipt } from './ppqReceipt';
import { modelsNeedKey, type AiProviderId } from './catalog';
import { alwaysSearches, type ModelInfo } from './models';
import { ADAPTERS, AiError, checkEnclave as checkVeniceEnclave, checkPpqEnclave as checkPpqEnclaveNow, type PpqEnclaveReport, type EncryptedKind, type ChatMessage, type ChatResult, type EnclaveReport, type FetchLike, type GeneratedImage, type ToolCall } from './providers';
import { memoryBlock } from '../core/memory';
import { cleanText, limitArguments, LIST_TIMEOUT_MS, McpSession, type EnabledTool, type ToolSpec } from './tools';

/**
 * The only way the app calls a provider. It applies the timeout, tells her "עצירה" from
 * a timeout, and checks that an answer came back. Adapted from kid-closet's src/ai/send.ts.
 *
 * The provider keeps nothing between calls: every call carries the whole conversation
 * (`messages`). The baseline instructions (src/ai/baseline.ts) go first, then what the parent
 * wrote for her; the child baseline is left out only when a parent switched the app to their
 * own use, and then what the parent wrote for a parent goes instead of what was written for her.
 * Today's date goes with every call, since a model has no clock.
 */

/** Nothing from the provider for this long means the call hangs. A long answer is fine: everything it sends restarts the clock. */
export const CHAT_IDLE_TIMEOUT_MS = 60_000;
/**
 * No text of the answer for this long ends the call too, however busy the connection looks:
 * a model may think for a while before it writes, but a stream of empty lines must not keep
 * the call open for ever.
 */
export const CHAT_NO_TEXT_TIMEOUT_MS = 180_000;
export const CHECK_TIMEOUT_MS = 20_000;
/** The list of models is one short answer; the parent waits this long for it at most. */
export const MODELS_TIMEOUT_MS = 20_000;
/** A picture arrives whole, with nothing in between; this is the longest she waits for one. */
export const IMAGE_TIMEOUT_MS = 120_000;
/** One tool call, from asking the server to its whole answer. */
export const TOOL_TIMEOUT_MS = 20_000;
/** Rounds of tool calls in one answer; after them the model answers with what it has. */
export const MAX_TOOL_ROUNDS = 4;
/** Tool calls run in one round; the model gets the limit line for the rest. */
export const MAX_TOOL_CALLS_PER_ROUND = 4;

/** What the model gets instead of a tool's answer. Fixed lines: nothing of a server's error reaches the model or her. */
export const TOOL_REFUSED = 'This tool call was not allowed. Answer without it.';
export const TOOL_FAILED = 'The tool failed and gave no answer. Answer without it.';
export const TOOL_EMPTY = 'The tool found nothing.';
export const TOOL_LIMIT = 'No more tool calls are allowed for this answer. Answer with what you have.';

const defaultFetch: FetchLike = (url, init) => fetch(url, init);

/**
 * The key as it is sent: without the spaces or line breaks a paste can add (they would
 * also stop the key from being recognised and removed from an error message). No key: no call.
 */
function usableKey(apiKey: string): string {
  const key = apiKey.trim();
  if (!key) throw new AiError('unauthorized', 'no key');
  return key;
}

/**
 * Runs `work` with a signal that aborts on the caller's stop, after `timeoutMs` without a
 * call to `alive`, or after `noProgressMs` without a call to `progress`, and reports whether
 * it was a stop or a timeout.
 */
async function withDeadline<T>(
  signal: AbortSignal | undefined,
  timeoutMs: number,
  work: (signal: AbortSignal, alive: () => void, progress: () => void) => Promise<T>,
  noProgressMs?: number,
): Promise<T> {
  // Stopped before it started: don't call the provider at all.
  if (signal?.aborted) throw new AiError('cancelled');
  const controller = new AbortController();
  let timedOut = false;
  const expire = () => {
    timedOut = true;
    controller.abort();
  };
  let timer = setTimeout(expire, timeoutMs);
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(expire, timeoutMs);
  };
  let progressTimer = noProgressMs === undefined ? undefined : setTimeout(expire, noProgressMs);
  const progress = () => {
    if (noProgressMs === undefined) return;
    clearTimeout(progressTimer);
    progressTimer = setTimeout(expire, noProgressMs);
  };
  const onStop = () => controller.abort();
  signal?.addEventListener('abort', onStop);
  try {
    return await work(controller.signal, alive, progress);
  } catch (err) {
    // An abort makes fetch (or reading the answer) fail with a plain AbortError; say which abort it was.
    if (controller.signal.aborted && !(err instanceof AiError)) {
      throw new AiError(timedOut ? 'timeout' : 'cancelled');
    }
    throw err;
  } finally {
    clearTimeout(timer);
    clearTimeout(progressTimer);
    signal?.removeEventListener('abort', onStop);
  }
}

export interface ChatRequest {
  provider: AiProviderId;
  /** The model the parent chose for the mode she is in. */
  model: string;
  /** What the parent wrote for her chats; may be empty. Sent after the baseline instructions, and only for a child: never when `kidUse` is false. */
  systemPrompt: string;
  /** What the parent wrote for a parent's own use; may be empty or missing. Sent only when `kidUse` is false: never for a child. */
  parentSystemPrompt?: string;
  /**
   * The skill attached to a parent's own chat (src/storage/settings.ts `instructionsFor`); may be
   * missing. Sent after `parentSystemPrompt`, and only when `kidUse` is false: never for a child.
   */
  skillPrompt?: string;
  /**
   * Her memory notes (src/core/memory.ts), sent inside <memory> after what the parent wrote for
   * her, and only when the call is for a child: never when `kidUse` is false, never with a search.
   */
  kidMemory?: readonly string[];
  /**
   * A parent's own memory notes, sent after what the parent wrote for a parent and before the
   * skill, and only when `kidUse` is false: never for a child, never with a search.
   */
  parentMemory?: readonly string[];
  /** Called once, when a model first answered a request that carried memory notes: the answer then keeps the mark. */
  onMemory?: () => void;
  /**
   * False only when a parent switched the app to their own use in the parent area: the
   * child baseline is then left out. Anything else, also when it is missing, means a child.
   */
  kidUse?: boolean;
  /** The whole conversation so far, oldest first, ending with her new message. A message may carry files she attached. */
  messages: ChatMessage[];
  apiKey: string;
  /**
   * Search mode: look the question up on the web first. What is sent in `messages` then also
   * reaches a search engine, through the provider. `auto` (a parent's own chat, Venice only): the
   * model decides whether to search, so the call is treated as a search call in every way (no
   * files, no tools, no E2EE, the search lines), since any of it may reach a search engine.
   */
  webSearch?: boolean | 'auto';
  /**
   * The provider's list tagged the model as supporting end-to-end encryption (saved with the
   * choice; never guessed from its name). The call is then encrypted (src/ai/e2ee.ts), except
   * a search call or a call that carries a file: Venice disables web search and takes no
   * files with E2EE, so those go as ordinary calls to the same enclave (TEE).
   */
  e2ee?: boolean;
  /**
   * PayPerQ's list tagged the model `zdr` (saved with the choice): every request of the answer
   * asks for zero data retention, search, file and tool calls too.
   */
  zdr?: boolean;
  /**
   * The tools mode: the tools the parent turned on, each with its server (src/ai/tools.ts).
   * Sent with every request of the answer; never with a search call or a call with a file,
   * and a call with tools is never end-to-end encrypted.
   */
  tools?: EnabledTool[];
  toolTimeoutMs?: number;
  /**
   * Whether the app is still in the hands it was in when the answer started (src/app/useChat.ts).
   * Asked before every request of the answer and before every tool call: once it says no, the
   * answer ends as cancelled, with no tool called, so a phone handed over mid-answer calls nothing more.
   */
  stillSameHands?: () => boolean;
  /**
   * The tools the call may offer as the settings say now (src/app/useChat.ts): a tool the parent
   * turned off, or whose server was marked otherwise, during the answer is not called. Absent =
   * the tools the answer started with.
   */
  toolsNow?: () => readonly EnabledTool[];
  /** Called with each piece of the answer as it arrives, so she sees it being written. */
  onDelta: (text: string) => void;
  /** E2EE only: called once the enclave's attestation passed and the call leaves encrypted (providers.ts). Never for an ordinary call. */
  onEncrypted?: (kind: EncryptedKind) => void;
  /** PayPerQ only: the routing receipt of each call of the answer, as PayPerQ wrote it (src/ai/ppqReceipt.ts); unchecked. */
  onReceipt?: (receipt: PpqReceipt) => void;
  /** Her "עצירה". The pieces already given to onDelta stay hers to keep. */
  signal?: AbortSignal;
  fetch?: FetchLike;
  /** The moment of the call, for the date line of the instructions; the phone's clock unless a test sets it. */
  now?: Date;
  idleTimeoutMs?: number;
  noTextTimeoutMs?: number;
}

/** What `sendChat` returns: the answer, and in the tools mode what was asked of tools on the way. */
export interface ChatAnswer extends ChatResult {
  /**
   * The tools mode: every reply that asked for tools and every tool's answer, in order (roles
   * `assistant` with `toolCalls`, and `tool`). Kept with the answer so a follow-up has them.
   * Absent when no tool was asked for.
   */
  toolTurns?: ChatMessage[];
  /** Why a tool call was refused or failed, for the parent area only: never stored or logged. */
  toolProblems?: string[];
}

/**
 * Sends the conversation to the provider the parent picked and streams the answer back.
 * In the tools mode, when the model asks for tools the phone calls them (src/ai/tools.ts),
 * adds their answers and asks again: at most `MAX_TOOL_ROUNDS` rounds.
 * Throws AiError with a reason the UI can explain; after a stop, a timeout or a dropped
 * connection the pieces already delivered are a partial answer the UI may keep.
 */
export async function sendChat(req: ChatRequest): Promise<ChatAnswer> {
  const apiKey = usableKey(req.apiKey);
  // Only Venice lets the model decide; anywhere else such a call is refused, never sent as something else.
  if (req.webSearch === 'auto' && req.provider !== 'venice') throw new AiError('bad-request', 'only Venice lets the model decide when to search');
  const searching = req.webSearch === true || req.webSearch === 'auto';
  // A search call never carries a file or a tool's answer: what goes into a search also reaches a search engine.
  const asGiven: ChatMessage[] = searching ? req.messages.filter((m) => m.role !== 'tool').map(({ role, content }) => ({ role, content })) : req.messages;
  // Only her messages carry files (an answer's are never sent), so only hers bring the lines about files.
  const withFile = asGiven.some((message) => message.role === 'user' && (message.files ?? []).length > 0);
  const tools = searching || withFile ? [] : (req.tools ?? []);
  const withTools = tools.length > 0;
  // Earlier tool turns go only with a call that offers tools, and so with the lines about tool
  // results: elsewhere a tool's text would reach the model without them. Their text before the
  // tool call is also in the answer that followed, so nothing she saw is lost.
  const messages = withTools ? asGiven : asGiven.filter((m) => m.role !== 'tool' && (m.toolCalls ?? []).length === 0);
  // One switch picks the built-in lines and the written ones, so a child's call can't carry
  // what was written for a parent, and a parent's can't carry what was written for her.
  const kidUse = req.kidUse !== false;
  // Memory notes are picked by the same switch: hers only for a child, a parent's only otherwise.
  // A search call carries none, since what it carries may reach a search engine; nor does a call
  // to a model that searches on every call, even sent without search (a file goes with it).
  const memory = searching || alwaysSearches(req.model) ? '' : memoryBlock(kidUse ? req.kidMemory : req.parentMemory);
  // A skill is a parent's, like what was written for a parent: left out here for a child, whatever the caller gave.
  const parts = kidUse ? [req.systemPrompt, memory] : [req.parentSystemPrompt ?? '', memory, req.skillPrompt ?? ''];
  const written = parts.map((part) => part.trim()).filter((part) => part !== '').join('\n\n');
  const systemPrompt = systemPromptFor(written, searching, withFile, kidUse, req.now ?? new Date(), withTools, memory !== '');
  const fetchFn = req.fetch ?? defaultFetch;
  // The notes count as sent once a model answered a request that carried them, never before:
  // a check that failed or a call cut before any answer sent nothing to mark.
  let memoryTold = false;
  const memoryReached = () => {
    if (memory === '' || memoryTold) return;
    memoryTold = true;
    req.onMemory?.();
  };
  const ask = (conversation: ChatMessage[]) => {
    const work = (signal: AbortSignal, alive: () => void, progress: () => void) =>
      ADAPTERS[req.provider].streamChat({
        model: req.model,
        systemPrompt,
        messages: conversation,
        apiKey,
        webSearch: searching,
        ...(req.webSearch === 'auto' ? { webSearchAuto: true } : {}),
        // The phone reads and calls tools itself, so a call with tools is never encrypted.
        e2ee: req.e2ee === true && !searching && !withFile && !withTools,
        ...(req.zdr === true ? { zdr: true } : {}),
        ...(withTools ? { tools: tools.map((tool) => tool.spec) } : {}),
        signal,
        fetch: fetchFn,
        onDelta: (text) => {
          progress();
          memoryReached();
          req.onDelta(text);
        },
        ...(req.onEncrypted ? { onEncrypted: req.onEncrypted } : {}),
        ...(req.onReceipt ? { onReceipt: req.onReceipt } : {}),
        onAlive: alive,
      });
    return withDeadline(req.signal, req.idleTimeoutMs ?? CHAT_IDLE_TIMEOUT_MS, work, req.noTextTimeoutMs ?? CHAT_NO_TEXT_TIMEOUT_MS);
  };

  const conversation = [...messages];
  const turns: ChatMessage[] = [];
  const problems: string[] = [];
  const sessions = new Map<string, McpSession>();
  let text = '';
  // Each pass asks the model once; with tools, at most MAX_TOOL_ROUNDS rounds run, and one more
  // pass gets the limit line. The tools stay offered on every pass, so the request stays valid.
  for (let pass = 0; ; pass++) {
    sameHands(req);
    const result = await ask(conversation);
    memoryReached();
    if (result.finishReason === 'content_filter') throw new AiError('refused');
    text += result.text;
    const calls = withTools ? (result.toolCalls ?? []) : [];
    if (calls.length === 0 || pass > MAX_TOOL_ROUNDS) {
      if (text === '') throw new AiError('bad-response', calls.length > 0 ? 'still asking for tools after the limit' : 'no answer text');
      const { toolCalls: _asked, ...answer } = result;
      void _asked;
      return { ...answer, text, ...(turns.length > 0 ? { toolTurns: turns } : {}), ...(problems.length > 0 ? { toolProblems: problems } : {}) };
    }
    const runs = pass < MAX_TOOL_ROUNDS;
    const answers = await Promise.all(
      calls.map(async (call, index): Promise<ChatMessage> => ({
        role: 'tool',
        toolCallId: call.id,
        content: runs && index < MAX_TOOL_CALLS_PER_ROUND ? await runTool(call, tools, sessions, fetchFn, req, problems) : TOOL_LIMIT,
      })),
    );
    const asked: ChatMessage = { role: 'assistant', content: result.text, toolCalls: calls };
    conversation.push(asked, ...answers);
    turns.push(asked, ...answers);
  }
}

/** The tool is still offered as the settings say now (`toolsNow`): the same name on the same server. */
function stillOffered(req: ChatRequest, tool: EnabledTool): boolean {
  return !req.toolsNow || req.toolsNow().some((now) => now.server === tool.server && now.spec.name === tool.spec.name);
}

/** Ends the answer as cancelled once the app changed hands (`stillSameHands`). */
function sameHands(req: ChatRequest): void {
  if (req.stillSameHands && !req.stillSameHands()) throw new AiError('cancelled', 'the app changed hands');
}

/**
 * Calls one tool the model asked for, and returns what the model gets back: the tool's answer,
 * or a fixed line when the call is refused (a tool that is not on, arguments that are not
 * what the tool takes: `limitArguments`) or fails. Only her "עצירה", or the app changing hands, ends the whole answer.
 */
async function runTool(call: ToolCall, tools: readonly EnabledTool[], sessions: Map<string, McpSession>, fetchFn: FetchLike, req: ChatRequest, problems: string[]): Promise<string> {
  // Before anything else: a tool is never called for whoever holds the app now.
  sameHands(req);
  // The model wrote this name: cleaned before the parent area shows it.
  const name = cleanText(call.name, 64);
  const tool = tools.find((t) => t.spec.name === call.name);
  if (!tool || !stillOffered(req, tool)) {
    problems.push(`asked for a tool that is not on: ${name}`);
    return TOOL_REFUSED;
  }
  let parsed: unknown;
  try {
    parsed = call.arguments.trim() === '' ? {} : JSON.parse(call.arguments);
  } catch {
    parsed = null;
  }
  const args = limitArguments(parsed, tool.spec.parameters);
  if (!args) {
    problems.push(`${name}: arguments are not what the tool takes`);
    return TOOL_REFUSED;
  }
  try {
    let session = sessions.get(tool.server);
    if (!session) {
      session = new McpSession(tool.server, tool.token, fetchFn);
      sessions.set(tool.server, session);
    }
    const running = session;
    // Checked again once the session is open, right before the call goes out: opening it takes a round trip.
    const beforeCall = () => {
      sameHands(req);
      if (!stillOffered(req, tool)) throw new AiError('bad-request', 'tool was turned off during the answer');
    };
    const answer = await withDeadline(req.signal, req.toolTimeoutMs ?? TOOL_TIMEOUT_MS, (signal) => running.callTool(tool.spec.name, args, signal, beforeCall));
    return answer.trim() === '' ? TOOL_EMPTY : answer;
  } catch (err) {
    if (err instanceof AiError && err.reason === 'cancelled') throw err;
    problems.push(`${name}: ${err instanceof AiError ? `${err.reason} ${err.revealDetail()}`.trim() : 'failed'}`);
    return TOOL_FAILED;
  }
}

export interface ImageRequest {
  provider: AiProviderId;
  /** The model the parent chose for drawing. */
  model: string;
  /** What she asked to draw, as she wrote it. Nothing else of the chat is sent. */
  prompt: string;
  apiKey: string;
  /** Her "עצירה". */
  signal?: AbortSignal;
  fetch?: FetchLike;
  timeoutMs?: number;
}

/**
 * Asks the provider for one picture of what she wrote, with safe mode on and the
 * child-safety line added. Throws AiError with a reason the UI can explain; a picture the
 * provider blurred or flagged is `refused` and never reaches the screen.
 */
export function generateImage(req: ImageRequest): Promise<GeneratedImage> {
  return withDeadline(req.signal, req.timeoutMs ?? IMAGE_TIMEOUT_MS, async (signal) =>
    ADAPTERS[req.provider].generateImage({
      model: req.model,
      prompt: req.prompt,
      safetyLine: IMAGE_BASELINE,
      apiKey: usableKey(req.apiKey),
      signal,
      fetch: req.fetch ?? defaultFetch,
    }),
  );
}

/** Checks the parent's key against the provider ("בדיקת חיבור"). Resolves with a note to show, if any. */
export function checkConnection(
  provider: AiProviderId,
  apiKey: string,
  options: { signal?: AbortSignal; fetch?: FetchLike; timeoutMs?: number } = {},
): Promise<string | null> {
  return withDeadline(options.signal, options.timeoutMs ?? CHECK_TIMEOUT_MS, async (signal) =>
    ADAPTERS[provider].checkKey({ apiKey: usableKey(apiKey), signal, fetch: options.fetch ?? defaultFetch }),
  );
}

/**
 * Checks the enclave of an end-to-end encrypted model now, for the parent's panel: the same
 * attestation check every encrypted call makes (providers.ts, `attest`). The call carries the
 * key, the model's name and a fresh nonce, nothing of hers. Only Venice has one; any other provider rejects.
 */
export function checkEnclave(
  provider: AiProviderId,
  model: string,
  apiKey: string,
  options: { signal?: AbortSignal; fetch?: FetchLike; timeoutMs?: number } = {},
): Promise<EnclaveReport> {
  if (provider !== 'venice') return Promise.reject(new AiError('bad-request', 'no enclave check for this provider'));
  return withDeadline(options.signal, options.timeoutMs ?? CHECK_TIMEOUT_MS, async (signal) =>
    checkVeniceEnclave({ model, apiKey: usableKey(apiKey), signal, fetch: options.fetch ?? defaultFetch }),
  );
}

/**
 * Checks PayPerQ's enclave now (providers.ts, `checkPpqEnclave`): its AWS attestation, with a
 * fresh nonce, against the PCR0 values PayPerQ publishes. Carries no key and nothing of hers.
 */
export function checkPpqEnclave(options: { signal?: AbortSignal; fetch?: FetchLike; timeoutMs?: number; now?: number } = {}): Promise<PpqEnclaveReport> {
  return withDeadline(options.signal, options.timeoutMs ?? CHECK_TIMEOUT_MS, async (signal) =>
    checkPpqEnclaveNow({ signal, fetch: options.fetch ?? defaultFetch, now: options.now ?? Date.now() }),
  );
}

/**
 * Asks a tool server which tools it has ("טעינת הכלים" in the parent area). The call carries the
 * server's token, if any, and nothing else. Rejects with an AiError, also for an address
 * outside the tools domain.
 */
export function listTools(url: string, token: string, options: { signal?: AbortSignal; fetch?: FetchLike; timeoutMs?: number } = {}): Promise<ToolSpec[]> {
  return withDeadline(options.signal, options.timeoutMs ?? LIST_TIMEOUT_MS, async (signal) => new McpSession(url, token.trim(), options.fetch ?? defaultFetch).listTools(signal));
}

/**
 * Asks the provider which models it has, for the parent area's picker. The call carries the
 * parent's key and nothing else: no chat, no name. Rejects with an AiError.
 */
export function listModels(provider: AiProviderId, apiKey: string, options: { signal?: AbortSignal; fetch?: FetchLike; timeoutMs?: number } = {}): Promise<ModelInfo[]> {
  return withDeadline(options.signal, options.timeoutMs ?? MODELS_TIMEOUT_MS, async (signal) =>
    // A list that takes no key is asked for without one, so it can be loaded before a key is saved.
    ADAPTERS[provider].listModels({ apiKey: modelsNeedKey(provider) ? usableKey(apiKey) : '', signal, fetch: options.fetch ?? defaultFetch }),
  );
}
