import { IMAGE_BASELINE, systemPromptFor } from './baseline';
import type { PpqReceipt } from '@castroi/llm-providers';
import { modelsNeedKey, type AiProviderId } from '@castroi/llm-providers';
import { alwaysSearches, type ModelInfo } from '@castroi/llm-providers';
import { ADAPTERS, AiError, checkEnclave as checkVeniceEnclave, checkPpqEnclave as checkPpqEnclaveNow, type PpqEnclaveReport, type AttestedEncryption, type ChatMessage, type EnclaveReport, type FetchLike, type GeneratedImage } from '@castroi/llm-providers';
import { memoryBlock } from '../core/memory';
import { TOOLS_DOMAIN } from './toolsDomain';
import { LIST_TIMEOUT_MS, McpSession, type EnabledTool, type ToolSpec } from '@castroi/llm-providers';
import { DEFAULT_BUDGET, defaultFetch, runChat, shapeCall, usableKey, withDeadline, type ChatAnswer, type SentToolCall, type ToolCallEnd } from '@castroi/llm-providers';

export {
  CHAT_IDLE_TIMEOUT_MS,
  CHAT_NO_TEXT_TIMEOUT_MS,
  CHAT_TOTAL_TIMEOUT_MS,
  DEFAULT_BUDGET,
  MAX_TOOL_CALLS_PER_ROUND,
  MAX_TOOL_ROUNDS,
  TOOL_EMPTY,
  TOOL_FAILED,
  TOOL_LIMIT,
  TOOL_REFUSED,
  TOOL_TIMEOUT_MS,
  type ChatAnswer,
} from '@castroi/llm-providers';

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

export const CHECK_TIMEOUT_MS = 20_000;
/** The list of models is one short answer; the parent waits this long for it at most. */
export const MODELS_TIMEOUT_MS = 20_000;
/** A picture arrives whole, with nothing in between; this is the longest she waits for one. */
export const IMAGE_TIMEOUT_MS = 120_000;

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
   * choice; never guessed from its name). The call is then encrypted (packages/llm-providers/src/e2ee.ts), except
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
   * The tools mode: the tools the parent turned on, each with its server (packages/llm-providers/src/tools.ts).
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
  /** Told of every tool call as it goes out, and then of how it ended: the parent area's record (src/storage/toolLog.ts). */
  onToolCall?: (call: SentToolCall) => (end: ToolCallEnd) => void;
  /** Called with each piece of the answer as it arrives, so she sees it being written. */
  onDelta: (text: string) => void;
  /** Called once what its kind says was proven (`AttestedEncryption`, providers.ts): Venice's E2EE or PayPerQ's seal. Never for an ordinary call. */
  onAttestedEncryption?: (kind: AttestedEncryption) => void;
  /** PayPerQ only: the routing receipt of each call of the answer, as PayPerQ wrote it (packages/llm-providers/src/ppqReceipt.ts); unchecked. */
  onReceipt?: (receipt: PpqReceipt) => void;
  /** Her "עצירה". The pieces already given to onDelta stay hers to keep. */
  signal: AbortSignal;
  /** The most one whole answer may take (`CHAT_TOTAL_TIMEOUT_MS` when absent). */
  totalTimeoutMs?: number;
  fetch?: FetchLike;
  /** The moment of the call, for the date line of the instructions; the phone's clock unless a test sets it. */
  now?: Date;
  idleTimeoutMs?: number;
  noTextTimeoutMs?: number;
}

/**
 * Sends the conversation to the provider the parent picked and streams the answer back
 * (packages/llm-providers/src/chatLoop.ts, `runChat`). This half holds kid-llm's own rules: the built-in lines and
 * what was written, for a child or for a parent's own use, the memory notes and when they go,
 * and the skill. Throws AiError with a reason the UI can explain.
 */
export async function sendChat(req: ChatRequest): Promise<ChatAnswer> {
  usableKey(req.apiKey);
  const shape = shapeCall(req);
  const { searching, withFile, withTools } = shape;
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
  // The notes count as sent once a model answered a request that carried them, never before:
  // a check that failed or a call cut before any answer sent nothing to mark.
  let memoryTold = false;
  const memoryReached = () => {
    if (memory === '' || memoryTold) return;
    memoryTold = true;
    req.onMemory?.();
  };
  return runChat({
    provider: req.provider,
    model: req.model,
    apiKey: req.apiKey,
    messages: req.messages,
    ...(req.webSearch !== undefined ? { webSearch: req.webSearch } : {}),
    ...(req.e2ee !== undefined ? { e2ee: req.e2ee } : {}),
    ...(req.tools ? { tools: req.tools } : {}),
    systemPrompt,
    writtenFor: { searching, withFile, withTools, e2ee: shape.e2ee },
    budget: DEFAULT_BUDGET,
    toolsDomain: TOOLS_DOMAIN,
    ...(req.zdr !== undefined ? { zdr: req.zdr } : {}),
    ...(req.toolTimeoutMs !== undefined ? { toolTimeoutMs: req.toolTimeoutMs } : {}),
    ...(req.stillSameHands ? { stillSameHands: req.stillSameHands } : {}),
    ...(req.toolsNow ? { toolsNow: req.toolsNow } : {}),
    ...(req.onToolCall ? { onToolCall: req.onToolCall } : {}),
    onDelta: req.onDelta,
    onModelAnswered: memoryReached,
    ...(req.onAttestedEncryption ? { onAttestedEncryption: req.onAttestedEncryption } : {}),
    ...(req.onReceipt ? { onReceipt: req.onReceipt } : {}),
    signal: req.signal,
    ...(req.totalTimeoutMs !== undefined ? { totalTimeoutMs: req.totalTimeoutMs } : {}),
    ...(req.fetch ? { fetch: req.fetch } : {}),
    ...(req.idleTimeoutMs !== undefined ? { idleTimeoutMs: req.idleTimeoutMs } : {}),
    ...(req.noTextTimeoutMs !== undefined ? { noTextTimeoutMs: req.noTextTimeoutMs } : {}),
  });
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
  return withDeadline(options.signal, options.timeoutMs ?? LIST_TIMEOUT_MS, async (signal) => new McpSession(url, TOOLS_DOMAIN, token.trim(), options.fetch ?? defaultFetch).listTools(signal));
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
